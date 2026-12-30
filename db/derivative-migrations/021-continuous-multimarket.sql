-- Extend restricted PAPER enrollment; financial commands are unchanged.
CREATE OR REPLACE FUNCTION continuous_control_v1(op text,rid uuid,worker_ uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account; job continuous_paper; run linear_run; stamp timestamptz:=clock_timestamp(); opening numeric;
BEGIN
 IF (SELECT mode FROM environment)<>'PAPER' THEN RAISE EXCEPTION 'offline paper required' USING ERRCODE='42501'; END IF;
 IF op IN ('enroll','start','pause','resume','stop','list') THEN
  PERFORM b11_fence();
  SELECT * INTO STRICT a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() AND provider_id='fixture' FOR UPDATE;
  IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
   THEN RAISE EXCEPTION 'continuous anchor denied' USING ERRCODE='42501'; END IF;
  IF op='list' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',account_id,'state',desired,'started',started)
    ORDER BY account_id),'[]') FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id);
  END IF;
  IF op='enroll' THEN
   IF (SELECT count(*) FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id)>=8
    OR coalesce(p#>>'{manifest,initialRevision}','') NOT IN ('synthetic.crypto.1','synthetic.gold.1','synthetic.silver.1','synthetic.wti.1','synthetic.brent.1','synthetic.sp500.1','synthetic.sensex.1','synthetic.stock.1') OR p#>>'{manifest,cadence,step}' IS NULL
    THEN RAISE EXCEPTION 'continuous enrollment denied'; END IF;
   opening:=linear_cents(p->'capital');
   IF opening<3200 OR opening>100000 THEN RAISE EXCEPTION 'continuous capital outside local bounds'; END IF;
   PERFORM futures_api_enroll(rid,jsonb_set(jsonb_set(p,'{selection}','{"runtime":"continuous-futures.1"}'),
     '{openingUSD}',to_jsonb(trim_scale(opening)::text)));
  IF p#>>'{manifest,initialRevision}'='synthetic.gold.1' THEN
   INSERT INTO linear_spec SELECT 'synthetic.gold.2',market,tick,lot,multiplier,currency,domain,low,high,
    1754784000000,initial_bps,maintenance_bps,max_leverage,fee_per_lot,max_lots
    FROM linear_spec WHERE revision='synthetic.gold.1' ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('ta.account_id',rid::text,true);
   INSERT INTO continuous_paper(tenant_id,account_id,anchor_id,controller,capital) VALUES(a.tenant_id,rid,a.account_id,member_key(),opening);
   RETURN jsonb_build_object('id',rid,'state','stopped');
  END IF;
  SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id AND account_id=rid FOR UPDATE;
  IF NOT ((op='start' AND job.desired='stopped') OR (op='pause' AND job.desired='running') OR
          (op='resume' AND job.desired='paused') OR op='stop') THEN RAISE EXCEPTION 'continuous lifecycle conflict'; END IF;
  UPDATE continuous_paper SET desired=CASE op WHEN 'pause' THEN 'paused' WHEN 'stop' THEN 'stopped' ELSE 'running' END,
   started=started OR op='start',worker=NULL,epoch=epoch+1,expires=NULL,next_due=stamp
   WHERE tenant_id=a.tenant_id AND account_id=rid RETURNING * INTO job;
  IF op IN ('pause','stop') THEN
   PERFORM set_config('ta.account_id',rid::text,true);
   UPDATE futures_api_state SET cancel_opening=true WHERE tenant_id=a.tenant_id AND account_id=rid;
  END IF;
  RETURN jsonb_build_object('id',rid,'state',job.desired);
 END IF;
 IF op NOT IN ('claim','done','status','metrics','heartbeat') OR rid IS DISTINCT FROM account_key()
 THEN RAISE EXCEPTION 'continuous command denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=rid;
 PERFORM set_config('ta.account_id',job.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',rid::text,true);
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=rid FOR UPDATE;
 SELECT * INTO STRICT run FROM linear_run WHERE tenant_id=job.tenant_id AND account_id=rid;
 IF op='status' THEN
  RETURN jsonb_build_object('cursor',run.cursor,'manifest',run.manifest,'state',job.desired,'projection',
    linear_read((SELECT cut FROM linear_wallet WHERE tenant_id=job.tenant_id AND account_id=rid)));
 END IF;
 IF op='metrics' THEN
  RETURN continuous_metrics(job.capital);
 END IF;
 IF op='heartbeat' THEN
  UPDATE continuous_paper SET expires=stamp+interval '15 seconds'
   WHERE tenant_id=job.tenant_id AND account_id=rid AND worker=worker_ AND epoch=(p->>'epoch')::bigint AND expires>stamp;
  IF NOT FOUND THEN RAISE EXCEPTION 'continuous lease expired' USING ERRCODE='42501'; END IF;
  RETURN '{}'::jsonb;
 END IF;
 IF op='done' THEN
  UPDATE continuous_paper SET worker=NULL, expires=NULL,next_due=stamp+CASE WHEN p->>'failed'='true' THEN interval '2 seconds' ELSE interval '100 milliseconds' END
   WHERE tenant_id=job.tenant_id AND account_id=rid AND worker=worker_ AND epoch=(p->>'epoch')::bigint;
  RETURN '{}'::jsonb;
 END IF;
 IF NOT job.started OR job.next_due>stamp OR job.expires>stamp OR worker_ IS NULL THEN RETURN NULL; END IF;
 UPDATE continuous_paper SET worker=worker_,epoch=epoch+1,expires=stamp+interval '15 seconds'
  WHERE tenant_id=job.tenant_id AND account_id=rid RETURNING * INTO job;
 RETURN jsonb_build_object('cursor',run.cursor,'manifest',run.manifest,'epoch',job.epoch::text);
END $$;

CREATE OR REPLACE FUNCTION linear_run_start(eid uuid,e jsonb,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job continuous_paper; child uuid:=account_key(); r jsonb; cancel_opening_ boolean;
BEGIN
 SELECT * INTO job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=child;
 IF NOT FOUND THEN RETURN linear_run_start_api(eid,e,expected); END IF;
 PERFORM set_config('ta.account_id',job.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',child::text,true);
 PERFORM continuous_fence(nullif(current_setting('ta.continuous_worker',true),'')::uuid,
                         nullif(current_setting('ta.continuous_epoch',true),'')::bigint);
 IF job.desired<>'running' THEN
  -- The existing linear gate considers this flag for administrative cancellations.
  UPDATE futures_api_state SET desired='paused' WHERE tenant_id=tenant_key() AND account_id=child;
 ELSE
  UPDATE futures_api_state SET desired='running' WHERE tenant_id=tenant_key() AND account_id=child;
 END IF;
 IF e->>'id' IS DISTINCT FROM ('continuous:'||expected) OR NOT coalesce(e->>'kind' IN ('quote','bar','funding','expiry','roll','halt'),false) THEN RAISE EXCEPTION 'continuous source rejected'; END IF;
 r:=linear_run_start_v1(eid,e,expected);
 SELECT cancel_opening INTO STRICT cancel_opening_ FROM futures_api_state WHERE tenant_id=tenant_key() AND account_id=child;
 RETURN r||jsonb_build_object('entriesEnabled',job.desired='running','cancelOpening',cancel_opening_);
END $$;
