-- No triggers on execution tables. Only the asynchronous projector reads committed evidence.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE notice_setting(
 tenant_id uuid,account_id uuid,member_id uuid,muted jsonb NOT NULL DEFAULT '[]',
 PRIMARY KEY(tenant_id,account_id,member_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account,
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id));
CREATE TABLE notice_receipt(
 tenant_id uuid,account_id uuid,member_id uuid,source text,event_key text,
 ordinal bigint GENERATED ALWAYS AS IDENTITY,resource text NOT NULL,guard_id uuid,venue_hash bytea,
 category text NOT NULL,kind text NOT NULL,severity text NOT NULL,occurred timestamptz NOT NULL,
 revision integer,visible boolean NOT NULL,read boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,member_id,source,event_key),
 FOREIGN KEY(tenant_id,account_id,member_id) REFERENCES notice_setting);
CREATE INDEX notice_history ON notice_receipt(tenant_id,account_id,member_id,source,resource,category,ordinal DESC);
CREATE INDEX notice_page ON notice_receipt(tenant_id,account_id,member_id,occurred DESC) WHERE visible;
CREATE INDEX activity_notices ON ta_testnet.activity(tenant_id,member_id,sequence);
CREATE INDEX intent_notices ON ta_testnet.intent(tenant_id,member_id,client_id);
ALTER TABLE notice_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON notice_setting,notice_receipt FROM PUBLIC;

-- Event keys are internal. No free-form activity details, broker identifiers or provider payloads leave SQL.
CREATE FUNCTION notice_emit(src text,k text,r text,g uuid,v bytea,c text,kind_ text,at_ timestamptz,
 rev integer DEFAULT NULL,transition boolean DEFAULT false) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE previous notice_receipt;last_outcome text;show_ boolean:=true;
BEGIN
 IF transition THEN
  SELECT * INTO previous FROM notice_receipt WHERE tenant_id=tenant_key() AND account_id=account_key()
    AND member_id=member_key() AND source=src AND resource=r AND category=c AND venue_hash IS NOT DISTINCT FROM v
    ORDER BY ordinal DESC LIMIT 1;
  -- A legacy risk warning already carries this worker transition. Record a
  -- hidden checkpoint so its recovery can still be delivered exactly once.
  IF kind_='LEGACY_FAILURE' THEN kind_:='WORKER_FAILED'; show_:=false; END IF;
  IF kind_='TERMINAL' THEN
   -- Intermediate working/partial observations must not erase unresolved
   -- uncertainty. Only an explicit terminal outcome closes that cycle.
   SELECT kind INTO last_outcome FROM notice_receipt
    WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()
     AND source=src AND resource=r AND category=c AND venue_hash IS NOT DISTINCT FROM v
     AND kind IN ('ORDER_UNCERTAIN','RECONCILED','ORDER_CANCELED','ORDER_REJECTED')
    ORDER BY ordinal DESC LIMIT 1;
   kind_:=CASE WHEN last_outcome='ORDER_UNCERTAIN' THEN 'RECONCILED' ELSE 'OBSERVED' END;
  END IF;
  IF kind_='FEED_FAILURE' AND (previous.kind IS NULL OR previous.kind='FEED_RECOVERED'
    OR at_>previous.occurred+interval '2 minutes') THEN kind_:='FEED_RETRY'; END IF;
  IF kind_='FEED_RECOVERED' AND (previous.kind IS NULL OR previous.kind='FEED_RETRY') THEN show_:=false; END IF;
  IF c IN ('broker','feed') AND EXISTS(SELECT FROM notice_receipt WHERE tenant_id=tenant_key()
     AND account_id=account_key() AND member_id=member_key() AND source=src AND resource=r AND category=c
     AND visible AND kind=kind_ AND occurred>at_-interval '60 seconds') THEN show_:=false; END IF;
  IF previous.kind=kind_ THEN
    -- A polled state (no journal key) needs no further receipt until it changes.
    IF k IS NULL THEN RETURN; END IF;
    show_:=false;
  ELSIF kind_ IN ('BROKER_RECOVERED','WORKER_RECOVERED') AND previous.kind IS NULL THEN
    RETURN;
  END IF;
 END IF;
 INSERT INTO notice_receipt(tenant_id,account_id,member_id,source,event_key,resource,guard_id,venue_hash,
   category,kind,severity,occurred,revision,visible)
 SELECT tenant_key(),account_key(),member_key(),src,coalesce(k,gen_random_uuid()::text),r,g,v,c,kind_,
  CASE WHEN kind_ IN ('EMERGENCY_STOP','PROTECTION_REJECTED','RISK_HALT','LIQUIDATION','RECONCILIATION_FAILED','QUARANTINED') THEN 'critical'
   WHEN kind_ IN ('ORDER_REJECTED','ORDER_EXPIRED','STALE_FEED','FEED_FAILURE','REAUTHORIZATION_REQUIRED','BROKER_DEGRADED','RECONCILIATION_REQUIRED',
    'EXECUTION_RESTRICTED','RISK_CAP','WORKER_FAILED','ORDER_CANCELED','ORDER_UNCERTAIN') THEN 'warning'
   ELSE 'info' END,at_,rev,show_ AND kind_ NOT IN ('OBSERVED','FEED_RETRY')
 FROM notice_setting WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()
 ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION notice_emit(text,text,text,uuid,bytea,text,text,timestamptz,integer,boolean) FROM PUBLIC;

CREATE FUNCTION notice_project(access_ jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE t uuid:=tenant_key();a uuid:=account_key();m uuid:=member_key(); x record; b record; v bytea;
 kind_ text; cat text; key_ text;
BEGIN
 PERFORM b11_fence();
 IF current_database()<>'ta_paper' OR NOT EXISTS(SELECT FROM b11_anchor WHERE (tenant_id,account_id,controller)=(t,a,m))
  THEN RAISE EXCEPTION 'scope denied' USING ERRCODE='42501'; END IF;
 INSERT INTO notice_setting(tenant_id,account_id,member_id) VALUES(t,a,m) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM notice_setting WHERE (tenant_id,account_id,member_id)=(t,a,m) FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 IF access_ ? 'market' THEN
  FOR x IN SELECT o.*,s.id FROM outbox o JOIN market_scan s ON s.id::text=o.payload->>'scanId'
    AND (s.tenant_id,s.account_id,s.member_id)=(t,a,m) AND NOT s.revoked
    AND now()>=s.valid_from AND now()<s.valid_until
    WHERE (o.tenant_id,o.account_id)=(t,a) AND o.event_type LIKE 'pick.market.%'
    AND o.payload->>'memberId'=m::text AND NOT EXISTS(SELECT FROM notice_receipt n
      WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)=(t,a,m,'market',o.event_id::text))
    ORDER BY o.seq LIMIT 64 LOOP
   PERFORM notice_emit('market',x.event_id::text,x.payload->>'pickId',x.id,NULL,'picks',x.payload->>'event',
      x.recorded_at,(x.payload->>'revision')::integer);
  END LOOP;
 END IF;
 IF access_ ? 'paper' THEN
  -- Spot PAPER risk and execution events belong to the anchor itself.
  FOR x IN SELECT o.*,d.result->>'status' AS decision FROM outbox o
    LEFT JOIN b07_decision d ON (d.tenant_id,d.account_id)=(t,a) AND d.risk_id::text=o.payload->>'riskDecisionId'
    WHERE (o.tenant_id,o.account_id)=(t,a) AND (o.event_type IN ('paper.bot.start','paper.bot.stop','paper.bot.pause',
     'paper.bot.resume','b08b.exit.rejected','b08b.accounting.quarantined','b08b.order.reconciled','b08.order.expired',
     'b08b.order.expired') OR (o.event_type='b07.risk.recorded' AND d.result->>'status' IN ('denied','reduced'))
     OR (o.event_type='b08.observation.recorded' AND (o.payload->>'state'='rejected' OR o.payload->>'discrepancy'='true')))
    AND NOT EXISTS(SELECT FROM notice_receipt n WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)
     =(t,a,m,'paper',o.event_id::text)) ORDER BY o.seq LIMIT 64 LOOP
   kind_:=CASE x.event_type WHEN 'paper.bot.start' THEN 'BOT_STARTED' WHEN 'paper.bot.stop' THEN 'BOT_STOPPED'
    WHEN 'paper.bot.pause' THEN 'BOT_PAUSED' WHEN 'paper.bot.resume' THEN 'BOT_RESUMED'
    WHEN 'b07.risk.recorded' THEN 'EXECUTION_RESTRICTED' WHEN 'b08b.exit.rejected' THEN 'PROTECTION_REJECTED'
    WHEN 'b08b.accounting.quarantined' THEN 'RECONCILIATION_FAILED'
    WHEN 'b08b.order.reconciled' THEN 'RECONCILED' WHEN 'b08.observation.recorded' THEN
     CASE WHEN x.payload->>'discrepancy'='true' THEN 'RECONCILIATION_REQUIRED' ELSE 'ORDER_REJECTED' END
    ELSE 'ORDER_EXPIRED' END;
   cat:=CASE WHEN kind_ LIKE 'BOT_%' THEN 'automation' WHEN kind_ LIKE 'RECONCIL%' THEN 'reconciliation'
     WHEN kind_ LIKE 'ORDER_%' THEN 'execution' ELSE 'risk' END;
   PERFORM notice_emit('paper',x.event_id::text,coalesce(x.payload->>'botId',x.payload->>'orderId',x.payload->>'riskDecisionId'),
     a,NULL,cat,kind_,x.recorded_at);
  END LOOP;
  FOR b IN SELECT * FROM continuous_paper WHERE (tenant_id,anchor_id,controller)=(t,a,m)
   AND pick_recipient(m,account_id) ORDER BY account_id LIMIT 8 LOOP
   IF b.last_pass IS NOT NULL AND b.pass_failed IS NOT NULL THEN
    kind_:=CASE WHEN NOT b.pass_failed THEN 'WORKER_RECOVERED'
     WHEN EXISTS(SELECT FROM operational_notice n WHERE (n.tenant_id,n.account_id,n.member_id,n.source_id)=(t,a,m,b.account_id)
       AND n.event_key=b.account_id::text||':'||b.control_revision::text||':'||b.epoch::text||':RISK_WARNING')
       THEN 'LEGACY_FAILURE' ELSE 'WORKER_FAILED' END;
    PERFORM notice_emit('paper',NULL,b.account_id::text,b.account_id,NULL,'automation',kind_,b.last_pass,NULL,true);
   END IF;
   FOR x IN SELECT o.* FROM outbox o WHERE (o.tenant_id,o.account_id)=(t,b.account_id)
    AND o.event_type LIKE 'perpetual.liquidation.%' AND NOT EXISTS(SELECT FROM notice_receipt n
     WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)=(t,a,m,'paper',o.event_id::text))
    ORDER BY o.seq LIMIT 16 LOOP
    PERFORM notice_emit('paper',x.event_id::text,b.account_id::text,b.account_id,NULL,'risk',
      CASE WHEN x.event_type='perpetual.liquidation.resolved' THEN 'LIQUIDATION_RESOLVED' ELSE 'LIQUIDATION' END,
      x.recorded_at,NULL,true);
   END LOOP;
  END LOOP;
 END IF;
 IF NOT (access_ ? 'testnet') THEN RETURN; END IF;
 SELECT state,updated_at,last_verified_at,snapshot->'sync'->>'failures' AS failures,
   sha256(convert_to(verified_venue_id,'UTF8')) AS venue INTO b
 FROM ta_testnet.broker_account WHERE (tenant_id,member_id)=(t,m) AND verified_venue_id IS NOT NULL;
 IF NOT FOUND THEN RETURN; END IF;
 v:=b.venue;
 kind_:=CASE WHEN b.state='unauthorized' THEN 'REAUTHORIZATION_REQUIRED'
   WHEN b.state='error' AND b.failures IN ('3','4','5','6') THEN 'BROKER_DEGRADED'
   WHEN b.state='connected' AND b.last_verified_at IS NOT NULL THEN 'BROKER_RECOVERED' END;
 IF kind_ IS NOT NULL THEN
  PERFORM notice_emit('testnet',NULL,a::text,NULL,v,'broker',kind_,b.updated_at,NULL,true);
 END IF;
 FOR x IN SELECT id,state,updated_at,last_error
  FROM ta_testnet.bot WHERE (tenant_id,member_id)=(t,m)
   AND ((state='emergency_stopped' AND NOT EXISTS(SELECT FROM notice_receipt n
     WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)=(t,a,m,'testnet','emergency:'||bot.id))) OR last_error='Venue position differs from confirmed bot inventory. Owner reconciliation required.') ORDER BY updated_at,id LIMIT 64 LOOP
  IF x.state='emergency_stopped' THEN
   PERFORM notice_emit('testnet','emergency:'||x.id,x.id::text,x.id,v,'risk','EMERGENCY_STOP',x.updated_at);
  END IF;
  IF x.last_error='Venue position differs from confirmed bot inventory. Owner reconciliation required.' THEN
   PERFORM notice_emit('testnet',NULL,x.id::text,x.id,v,'reconciliation','RECONCILIATION_REQUIRED',x.updated_at,NULL,true);
  END IF;
 END LOOP;
 -- Anti-join rather than max(sequence): concurrent writers can commit in reverse sequence order.
 FOR x IN SELECT d.sequence,d.event,d.bot_id,d.recorded_at,
   (d.detail='Bot orders reconciled. No residual account position observed for this instrument.'
    AND ta_testnet.emergency_complete(bot)) AS complete
   FROM ta_testnet.activity d JOIN ta_testnet.bot bot ON bot.id=d.bot_id AND (bot.tenant_id,bot.member_id)=(t,m)
   WHERE (d.tenant_id,d.member_id)=(t,m) AND d.event IN ('start','resume','stop','pause','risk_halt','risk_cap',
    'authorization_revoked','restart_reconcile_paused','feed_stale','feed_invalid','feed_error','emergency_reconciled',
    'owner_manual_close','owner_quarantine','reconcile_discrepancy','fill_discrepancy','intent_blocked')
   AND NOT EXISTS(SELECT FROM notice_receipt n WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)
      =(t,a,m,'testnet','a:'||d.sequence)) ORDER BY d.sequence LIMIT 64 LOOP
  kind_:=CASE x.event WHEN 'start' THEN 'BOT_STARTED' WHEN 'resume' THEN 'BOT_RESUMED'
    WHEN 'stop' THEN 'BOT_STOPPED' WHEN 'pause' THEN 'BOT_PAUSED' WHEN 'risk_halt' THEN 'RISK_HALT'
    WHEN 'risk_cap' THEN 'RISK_CAP' WHEN 'feed_stale' THEN 'STALE_FEED'
    WHEN 'feed_invalid' THEN 'FEED_FAILURE' WHEN 'feed_error' THEN 'FEED_FAILURE'
    WHEN 'owner_quarantine' THEN 'QUARANTINED' WHEN 'owner_manual_close' THEN 'MANUAL_CLOSE_VERIFIED'
    WHEN 'emergency_reconciled' THEN CASE WHEN x.complete THEN 'EMERGENCY_RECONCILED' ELSE 'RECONCILIATION_REQUIRED' END
    WHEN 'reconcile_discrepancy' THEN 'RECONCILIATION_FAILED' WHEN 'fill_discrepancy' THEN 'RECONCILIATION_FAILED'
    ELSE 'EXECUTION_RESTRICTED' END;
  cat:=CASE WHEN kind_ LIKE 'BOT_%' THEN 'automation' WHEN x.event LIKE 'feed_%' THEN 'feed'
    WHEN kind_ IN ('EXECUTION_RESTRICTED','RISK_CAP','RISK_HALT') THEN 'risk' ELSE 'reconciliation' END;
  PERFORM notice_emit('testnet','a:'||x.sequence,x.bot_id::text,x.bot_id,v,cat,kind_,x.recorded_at,NULL,true);
 END LOOP;
 -- Only a later persisted strategy signal demonstrates feed recovery.
 FOR x IN SELECT bot.id,(bot.last_signal->>'at')::timestamptz AS at_ FROM ta_testnet.bot bot
  WHERE (tenant_id,member_id)=(t,m) AND last_signal->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
  AND EXISTS(SELECT FROM notice_receipt n WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.category,n.guard_id)
    =(t,a,m,'testnet','feed',bot.id))
  AND NOT EXISTS(SELECT FROM ta_testnet.activity d WHERE d.bot_id=bot.id AND d.event LIKE 'feed_%'
    AND d.recorded_at>=(bot.last_signal->>'at')::timestamptz) LOOP
  PERFORM notice_emit('testnet',NULL,x.id::text,x.id,v,'feed','FEED_RECOVERED',x.at_,NULL,true);
 END LOOP;
 FOR x IN SELECT e.sequence,e.kind,e.recorded_at,e.facts->>'rawState' AS raw,e.facts->>'remaining' AS remaining,
    i.client_id,i.bot_id,i.state,i.terms->>'size' AS size
    FROM ta_testnet.intent i JOIN ta_testnet.event e USING(client_id)
    JOIN ta_testnet.bot bot ON bot.id=i.bot_id AND (bot.tenant_id,bot.member_id)=(t,m)
    WHERE (i.tenant_id,i.member_id)=(t,m) AND e.kind IN ('unknown','observed')
    AND NOT EXISTS(SELECT FROM notice_receipt n WHERE (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)
      =(t,a,m,'testnet','e:'||e.sequence)) ORDER BY e.sequence LIMIT 64 LOOP
  key_:='e:'||x.sequence;
  IF x.kind='unknown' THEN
   kind_:='ORDER_UNCERTAIN';
  ELSIF x.raw='rejected' AND x.state='observed_rejected' THEN kind_:='ORDER_REJECTED';
  ELSIF x.raw IN ('cancelled','canceled') AND x.state='observed_canceled' THEN kind_:='ORDER_CANCELED';
  ELSIF x.raw IN ('closed','filled') AND x.remaining='0' AND x.state='observed_filled' THEN kind_:='TERMINAL';
  ELSIF x.remaining ~ '^[0-9]{1,12}$' AND x.size ~ '^[0-9]{1,12}$'
   AND x.remaining::numeric BETWEEN 1 AND x.size::numeric-1 AND EXISTS(
    SELECT FROM ta_testnet.fill f WHERE f.client_id=x.client_id AND f.bot_id=x.bot_id) THEN kind_:='PARTIAL_FILL';
  ELSE kind_:='OBSERVED'; END IF;
  PERFORM notice_emit('testnet',key_,x.client_id,x.bot_id,v,'execution',kind_,x.recorded_at,NULL,true);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION notice_project(jsonb) FROM PUBLIC;

-- Retain a single authoritative read flag for each legacy row. Resource grants are live.
CREATE FUNCTION notice_rows(access_ jsonb) RETURNS TABLE(id text,src text,k text,resource text,category text,
 kind text,severity text,occurred timestamptz,revision int,seen boolean) LANGUAGE sql STABLE
 SET search_path=pg_catalog,ta,pg_temp AS $$
 WITH scope AS (SELECT tenant_key() t,account_key() a,member_key() m),
 rows_ AS (
 SELECT 'synthetic' src,n.event_key k,split_part(n.event_key,':',1) resource,'picks' category,
   f.document->'revisions'->-1->>'event' kind,'info' severity,f.committed_at occurred,
   split_part(n.event_key,':',2)::integer revision,n.read seen
 FROM scope JOIN pick_notice n ON (n.tenant_id,n.account_id,n.member_id)=(t,a,m)
 JOIN pick_fact f USING(tenant_id,account_id,event_key) WHERE access_ ? 'picks'
 UNION ALL
 SELECT 'legacy',n.event_key,n.source_id::text,CASE WHEN n.kind='RISK_WARNING' THEN 'risk' ELSE 'automation' END,
  CASE WHEN n.kind='RISK_WARNING' THEN n.kind WHEN n.document->>'state'='running' THEN 'BOT_STARTED'
       WHEN n.document->>'state'='paused' THEN 'BOT_PAUSED' ELSE 'BOT_STOPPED' END,
  CASE WHEN n.kind='RISK_WARNING' THEN 'warning' ELSE 'info' END,
  (n.document->>'occurredAt')::timestamptz,NULL,n.read
 FROM scope JOIN operational_notice n ON (n.tenant_id,n.account_id,n.member_id)=(t,a,m)
 WHERE access_ ? 'paper' AND pick_recipient(m,n.source_id)
 UNION ALL
 SELECT n.source,n.event_key,CASE WHEN n.source='testnet' AND n.category='execution' THEN n.guard_id::text ELSE n.resource END,n.category,n.kind,n.severity,n.occurred,n.revision,n.read
 FROM scope JOIN notice_receipt n ON (n.tenant_id,n.account_id,n.member_id)=(t,a,m)
 WHERE n.visible AND access_ ? n.source AND CASE n.source
  WHEN 'paper' THEN pick_recipient(m,n.guard_id)
  WHEN 'market' THEN EXISTS(SELECT FROM market_scan s WHERE s.id=n.guard_id AND (s.tenant_id,s.account_id,s.member_id)=(t,a,m)
    AND NOT s.revoked AND s.valid_from<=clock_timestamp() AND s.valid_until>clock_timestamp())
  WHEN 'testnet' THEN EXISTS(SELECT FROM ta_testnet.broker_account b WHERE (b.tenant_id,b.member_id)=(t,m)
    AND sha256(convert_to(b.verified_venue_id,'UTF8'))=n.venue_hash)
    AND (n.guard_id IS NULL OR EXISTS(SELECT FROM ta_testnet.bot b WHERE (b.tenant_id,b.member_id,b.id)=(t,m,n.guard_id)))
  ELSE false END)
 SELECT encode(sha256(convert_to(concat_ws('/',t,a,m,src,k),'UTF8')),'hex'),rows_.* FROM rows_,scope
 WHERE NOT EXISTS(SELECT FROM notice_setting pref WHERE (pref.tenant_id,pref.account_id,pref.member_id)=(t,a,m)
    AND pref.muted ? rows_.category)
$$;
REVOKE ALL ON FUNCTION notice_rows(jsonb) FROM PUBLIC;
CREATE FUNCTION notification_inbox(access_ jsonb,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE t uuid:=tenant_key();a uuid:=account_key();m uuid:=member_key();prefs jsonb;result jsonb; affected int;
BEGIN
 PERFORM b11_fence();
 IF current_database()<>'ta_paper' OR NOT EXISTS(SELECT FROM b11_anchor WHERE (tenant_id,account_id,controller)=(t,a,m))
  THEN RAISE EXCEPTION 'scope denied' USING ERRCODE='42501'; END IF;
 IF p->>'action'='preferences' THEN
  IF jsonb_typeof(p->'muted') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'muted')>7 OR EXISTS(
    SELECT FROM jsonb_array_elements_text(p->'muted') v WHERE v NOT IN ('picks','broker','risk','execution','automation','feed','reconciliation'))
   THEN RAISE EXCEPTION 'invalid preferences'; END IF;
  INSERT INTO notice_setting VALUES(t,a,m,p->'muted') ON CONFLICT(tenant_id,account_id,member_id) DO UPDATE SET muted=excluded.muted;
 ELSIF p->>'action' IN ('read','readAll') THEN
  WITH target AS MATERIALIZED (SELECT * FROM notice_rows(access_) WHERE p->>'action'='readAll' OR id=p->>'id'),
   s AS (UPDATE pick_notice n SET read=true FROM target x WHERE x.src='synthetic' AND NOT n.read
     AND (n.tenant_id,n.account_id,n.member_id,n.event_key)=(t,a,m,x.k)),
   l AS (UPDATE operational_notice n SET read=true FROM target x WHERE x.src='legacy' AND NOT n.read
     AND (n.tenant_id,n.account_id,n.member_id,n.event_key)=(t,a,m,x.k)),
   r AS (UPDATE notice_receipt n SET read=true FROM target x WHERE NOT n.read
     AND (n.tenant_id,n.account_id,n.member_id,n.source,n.event_key)=(t,a,m,x.src,x.k))
   SELECT count(*) INTO affected FROM target;
  IF affected=0 AND p->>'action'='read' THEN RAISE EXCEPTION 'notice unavailable' USING ERRCODE='42501'; END IF;
 END IF;
 SELECT muted INTO prefs FROM notice_setting WHERE (tenant_id,account_id,member_id)=(t,a,m);
 prefs:=coalesce(prefs,'[]');
 IF p->>'action'='watermark' THEN
  SELECT jsonb_build_array(count(*),count(*) FILTER(WHERE NOT seen),max(occurred),bit_xor(hashtextextended(id,seen::int))::text,prefs) INTO result FROM notice_rows(access_);
  RETURN result;
 END IF;
 WITH allowed AS MATERIALIZED (SELECT *,floor(extract(epoch FROM occurred)*1000000)::bigint AS stamp FROM notice_rows(access_)),
 page AS (SELECT * FROM allowed WHERE (NOT p ? 'category' OR category=p->>'category')
    AND (NOT p ? 'severity' OR severity=p->>'severity')
    AND (NOT p ? 'cursor' OR (stamp,id)<(split_part(p->>'cursor',':',1)::bigint,split_part(p->>'cursor',':',2)))
    ORDER BY stamp DESC,id DESC LIMIT 21),
 shown AS (SELECT * FROM page ORDER BY stamp DESC,id DESC LIMIT 20)
 SELECT jsonb_build_object('muted',prefs,'unreadCount',(SELECT count(*) FROM allowed WHERE NOT seen),
   'nextCursor',CASE WHEN (SELECT count(*) FROM page)>20 THEN
    (SELECT stamp||':'||id FROM shown ORDER BY stamp,id LIMIT 1) END,
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'source',src,'category',category,
    'severity',severity,'type',kind,'occurredAt',occurred,'read',seen,'resourceId',resource,'revision',revision,
    'hypothetical',src IN ('synthetic','market'),'environment',CASE WHEN src IN ('testnet','market') THEN 'india-testnet' ELSE 'PAPER' END,
    'provider',CASE WHEN src IN ('testnet','market') THEN 'delta-india' ELSE 'simulation' END)
    ORDER BY stamp DESC,id DESC) FROM shown),'[]')) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION notification_inbox(jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN
 IF current_database()='ta_paper' THEN
  GRANT EXECUTE ON FUNCTION ta.notice_project(jsonb),ta.notification_inbox(jsonb,jsonb) TO ta_paper_linear;
 END IF;
END $$;

-- Keep the execution operator and the financial writer out of inbox persistence.
DO $$ BEGIN
 IF current_database()='ta_paper' THEN
  CREATE ROLE ta_paper_notifier NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
  GRANT USAGE,CREATE ON SCHEMA ta TO ta_paper_notifier;
  GRANT USAGE ON SCHEMA ta_testnet TO ta_paper_notifier;
  GRANT EXECUTE ON FUNCTION tenant_key(),account_key(),member_key(),authorized(),b11_fence(),
   pick_recipient(uuid,uuid),ta_testnet.emergency_complete(ta_testnet.bot) TO ta_paper_notifier;
  GRANT SELECT ON b11_anchor,b07_decision,market_scan,outbox,continuous_paper,pick_fact,pick_notice,operational_notice,
   ta_testnet.activity,ta_testnet.intent,ta_testnet.event,ta_testnet.bot TO ta_paper_notifier;
  GRANT SELECT(client_id,bot_id) ON ta_testnet.fill TO ta_paper_notifier;
  GRANT SELECT(tenant_id,member_id,state,updated_at,last_verified_at,snapshot,verified_venue_id)
   ON ta_testnet.broker_account TO ta_paper_notifier;
  GRANT UPDATE(read) ON pick_notice,operational_notice,notice_receipt TO ta_paper_notifier;
  GRANT SELECT,INSERT ON notice_setting,notice_receipt TO ta_paper_notifier;
  GRANT UPDATE(muted) ON notice_setting TO ta_paper_notifier;
  CREATE POLICY scoped ON notice_setting TO ta_paper_notifier USING
    (tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key() AND authorized());
  CREATE POLICY scoped ON notice_receipt TO ta_paper_notifier USING
    (tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key() AND authorized());
  CREATE POLICY owned_risk ON outbox FOR SELECT TO ta_paper_notifier USING
    (tenant_id=tenant_key() AND event_type LIKE 'perpetual.liquidation.%' AND pick_recipient(member_key(),account_id));
  ALTER FUNCTION notice_emit(text,text,text,uuid,bytea,text,text,timestamptz,integer,boolean) OWNER TO ta_paper_notifier;
  ALTER FUNCTION notice_rows(jsonb) OWNER TO ta_paper_notifier;
  ALTER FUNCTION notice_project(jsonb) OWNER TO ta_paper_notifier;
  ALTER FUNCTION notification_inbox(jsonb,jsonb) OWNER TO ta_paper_notifier;
  REVOKE CREATE ON SCHEMA ta FROM ta_paper_notifier;
 END IF;
END $$;
