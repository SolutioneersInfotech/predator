SET LOCAL search_path=ta,pg_catalog;
ALTER TABLE continuous_paper ADD COLUMN control_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE continuous_paper ADD COLUMN last_pass timestamptz;
ALTER TABLE continuous_paper ADD COLUMN pass_failed boolean;
CREATE FUNCTION continuous_progress() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF NEW.desired<>OLD.desired THEN NEW.control_revision:=OLD.control_revision+1; END IF;
 IF OLD.worker IS NOT NULL AND NEW.worker IS NULL AND OLD.epoch=NEW.epoch THEN
  NEW.last_pass:=clock_timestamp();
  NEW.pass_failed:=NEW.next_due>clock_timestamp()+interval '1 second';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER continuous_progress BEFORE UPDATE ON continuous_paper FOR EACH ROW EXECUTE FUNCTION continuous_progress();

-- Scope and lock the anchor before checking command receipts or child IDs.
CREATE FUNCTION bot_dashboard(op text,command_id_ uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE parent uuid:=account_key(); jobs jsonb; j continuous_paper; old futures_api_receipt; rid uuid;
 result jsonb; status jsonb; rows_ jsonb:='[]'; action_ text:=p->>'action'; body jsonb;
BEGIN
 jobs:=continuous_control('list',NULL,NULL,'{}');
 IF op='command' AND command_id_ IS NOT NULL THEN
  SELECT * INTO old FROM futures_api_receipt WHERE tenant_id=tenant_key() AND account_id=parent AND command_id=command_id_;
  IF FOUND THEN
   IF old.operation<>'continuous' OR old.request IS DISTINCT FROM p THEN RAISE EXCEPTION 'command conflict' USING ERRCODE='P0409'; END IF;
   PERFORM set_config('ta.account_id',old.result->>'id',true);
   PERFORM b11_fence();
   PERFORM set_config('ta.account_id',parent::text,true);
   RETURN old.result;
  END IF;
  IF action_ IN ('enroll','enrollFixture') THEN
   IF jsonb_array_length(jobs)>=8 THEN RAISE EXCEPTION 'wallet limit' USING ERRCODE='P0429'; END IF;
   rid:=gen_random_uuid();
   PERFORM continuous_control(action_,rid,NULL,p-'action');
   PERFORM set_config('ta.account_id',parent::text,true);
  ELSE
   rid:=(p->>'id')::uuid;
   SELECT * INTO j FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=rid AND anchor_id=parent FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'unknown wallet' USING ERRCODE='P0404'; END IF;
   PERFORM set_config('ta.account_id',rid::text,true);
   PERFORM b11_fence();
   PERFORM set_config('ta.account_id',parent::text,true);
   IF j.control_revision IS DISTINCT FROM (p->>'revision')::bigint THEN RAISE EXCEPTION 'stale control' USING ERRCODE='P0412'; END IF;
   IF NOT coalesce((action_='start' AND j.desired='stopped') OR (action_='pause' AND j.desired='running')
      OR (action_='resume' AND j.desired='paused') OR (action_='stop' AND j.desired<>'stopped'),false)
    THEN RAISE EXCEPTION 'invalid control' USING ERRCODE='P0409'; END IF;
   PERFORM continuous_control(action_,rid,NULL,'{}');
   PERFORM set_config('ta.account_id',parent::text,true);
  END IF;
  result:=jsonb_build_object('id',rid);
  INSERT INTO futures_api_receipt VALUES(tenant_key(),parent,command_id_,'continuous',p,result,NULL);
  RETURN result;
 END IF;
 IF op IS DISTINCT FROM 'snapshot' THEN RAISE EXCEPTION 'invalid dashboard request'; END IF;
 FOR j IN SELECT * FROM continuous_paper WHERE tenant_id=tenant_key() AND anchor_id=parent ORDER BY account_id FOR UPDATE LOOP
  rid:=j.account_id;
  PERFORM set_config('ta.account_id',rid::text,true);
  BEGIN
   PERFORM b11_fence();
  EXCEPTION WHEN insufficient_privilege THEN
   PERFORM set_config('ta.account_id',parent::text,true);
   CONTINUE;
  END;
  status:=continuous_control('status',rid,NULL,'{}');
  SELECT jsonb_build_object('id',rid,'state',j.desired,'revision',j.control_revision::text,'capital',trim_scale(j.capital)::text,
    'cursor',r.cursor,'variant',r.manifest->>'variant','frame',r.manifest#>>'{cadence,resolution}',
    'instrument',r.manifest->>'initialRevision','scenario',coalesce(r.manifest->>'scenario','synthetic'),
    'health',CASE WHEN NOT j.started THEN 'idle' WHEN j.expires>clock_timestamp() THEN 'leased'
        WHEN j.pass_failed THEN 'retrying' WHEN j.last_pass>clock_timestamp()-interval '15 seconds' THEN 'recent'
        ELSE 'no recent pass' END,
    'feed',CASE WHEN r.checkpoint#>>'{quote,effectiveAt}' IS NULL THEN 'unavailable' ELSE status#>>'{projection,valuation}' END,
    'stop',r.checkpoint#>>'{stop,stop}','metrics',continuous_metrics(j.capital),
    'fillCount',(SELECT count(*) FROM linear_fill WHERE tenant_id=j.tenant_id AND account_id=rid),
    'curve',(SELECT coalesce(jsonb_agg(v ORDER BY n),'[]') FROM (
      SELECT cursor n,linear_run_event.result#>>'{projection,equityUSD}' v FROM linear_run_event WHERE tenant_id=j.tenant_id AND account_id=rid
      ORDER BY cursor DESC LIMIT 120) x),
    'signals',(SELECT coalesce(jsonb_agg(v ORDER BY n DESC),'[]') FROM (
      SELECT cursor n,jsonb_build_object('cut',cut,'reason',decision->>'reason','lots',(decision->>'lots')::int) v
      FROM linear_run_event WHERE tenant_id=j.tenant_id AND account_id=rid AND decision IS NOT NULL ORDER BY cursor DESC LIMIT 20) x),
    'orders',(SELECT coalesce(jsonb_agg(v ORDER BY n DESC),'[]') FROM (
      SELECT prepare_cut n,jsonb_build_object('id',order_id,'side',side,'lots',lots,'filled',filled,'state',state,'reduce',reducing,
        'reason',coalesce((SELECT lr.request#>>'{1,reason}' FROM linear_receipt lr
          WHERE lr.tenant_id=j.tenant_id AND lr.account_id=rid AND lr.receipt_id=o.order_id),
          CASE WHEN reducing THEN 'reduction' ELSE 'entry' END)) v
      FROM linear_order o WHERE tenant_id=j.tenant_id AND account_id=rid ORDER BY prepare_cut DESC LIMIT 20) x),
    'fills',(SELECT coalesce(jsonb_agg(v ORDER BY n DESC),'[]') FROM (
      SELECT cut n,jsonb_build_object('cut',cut,'orderId',order_id,'lots',lots,'price',price::text,'fee',fee::text) v
      FROM linear_fill WHERE tenant_id=j.tenant_id AND account_id=rid ORDER BY cut DESC LIMIT 20) x))
  INTO STRICT body FROM linear_run r WHERE r.tenant_id=j.tenant_id AND r.account_id=rid;
  rows_:=rows_||jsonb_build_array(body||jsonb_build_object('projection',status->'projection'));
  PERFORM set_config('ta.account_id',parent::text,true);
 END LOOP;
 RETURN rows_;
END $$;
DO $$ DECLARE w text:=current_database()||'_linear_writer'; s text:=current_database()||'_linear';
BEGIN
 REVOKE ALL ON FUNCTION continuous_progress(),bot_dashboard(text,uuid,jsonb) FROM PUBLIC;
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION bot_dashboard(text,uuid,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION bot_dashboard(text,uuid,jsonb) TO %I',s);
END $$;
