SET LOCAL search_path=ta,pg_catalog;

-- Positive and negative exact ties use half-even. No binary floating point.
CREATE FUNCTION b08b_money(x numeric) RETURNS numeric LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT trim_scale(sign(x)*(floor(abs(x)*100)+CASE WHEN mod(abs(x)*100,1)>0.5
 OR (mod(abs(x)*100,1)=0.5 AND mod(floor(abs(x)*100),2)=1) THEN 1 ELSE 0 END)/100)
$$;

CREATE FUNCTION b08b_ratio_money(n numeric,d numeric) RETURNS numeric LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT trim_scale(sign(n)*(div(abs(n)*100,d)+CASE WHEN mod(abs(n)*100,d)*2>d
 OR (mod(abs(n)*100,d)*2=d AND mod(div(abs(n)*100,d),2)=1) THEN 1 ELSE 0 END)/100)
$$;

CREATE TABLE b08b_basis (
 tenant_id uuid,account_id uuid,fill_id uuid,slice_id uuid,
 gross pos_amount NOT NULL,settled amount NOT NULL CHECK(settled>=0),
 PRIMARY KEY(tenant_id,account_id,fill_id,slice_id),
 FOREIGN KEY(tenant_id,account_id,fill_id,slice_id) REFERENCES fill_alloc
);
CREATE TABLE b08b_receipt (
 tenant_id uuid,account_id uuid,execution_id text,document jsonb NOT NULL,fill_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,account_id,execution_id),
 FOREIGN KEY(tenant_id,account_id,execution_id) REFERENCES b08_execution_fact,
 FOREIGN KEY(tenant_id,account_id,fill_id) REFERENCES fill
);
CREATE TABLE b08b_recovered (
 tenant_id uuid,account_id uuid,risk_id uuid,bot_id uuid,reason text NOT NULL,
 PRIMARY KEY(tenant_id,account_id,risk_id,bot_id),
 FOREIGN KEY(tenant_id,account_id,risk_id,bot_id) REFERENCES b07_hold
);
CREATE TABLE b08b_terminal (
 tenant_id uuid,account_id uuid,order_id uuid,document jsonb NOT NULL,
 PRIMARY KEY(tenant_id,account_id,order_id),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES venue_order
);
CREATE TABLE b08b_quarantine (
 tenant_id uuid,account_id uuid,order_id uuid,event jsonb NOT NULL,reason text NOT NULL,
 PRIMARY KEY(tenant_id,account_id,order_id,event),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES venue_order
);
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['b08b_basis','b08b_receipt','b08b_recovered','b08b_terminal','b08b_quarantine'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION refuse_change()',rel);
 END LOOP;
END $$;

-- Stateless cumulative weighted-fair allocation, shared by all partial fills.
-- The bounded synthetic profile accepts at most 100000 awarded lots per event.
CREATE FUNCTION b08b_awards(plan jsonb,awarded jsonb,n bigint) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE result jsonb:='{}'; total numeric; prior numeric; k bigint; winner text; counts jsonb:=awarded;
BEGIN
 IF n<1 OR n>100000 OR jsonb_typeof(plan)<>'object' OR plan='{}'::jsonb THEN
   RAISE EXCEPTION 'invalid allocation size'; END IF;
 SELECT sum(value::numeric) INTO total FROM jsonb_each_text(plan);
 SELECT coalesce(sum(value::numeric),0) INTO prior FROM jsonb_each_text(awarded);
 IF EXISTS(SELECT FROM jsonb_each_text(plan) WHERE value !~ '^[1-9][0-9]{0,18}$')
 OR EXISTS(SELECT FROM jsonb_each_text(counts) WHERE NOT plan ? key OR value !~ '^[0-9]{1,19}$' OR value::numeric>(plan->>key)::numeric)
 OR prior+n>total THEN RAISE EXCEPTION 'allocation exceeds plan'; END IF;
 FOR k IN 1..n LOOP
   SELECT key INTO STRICT winner FROM jsonb_each_text(plan)
   WHERE coalesce((counts->>key)::numeric,0)<value::numeric
   ORDER BY (prior+k)*value::numeric-coalesce((counts->>key)::numeric,0)*total DESC,key LIMIT 1;
   counts:=jsonb_set(counts,ARRAY[winner],to_jsonb(coalesce((counts->>winner)::bigint,0)+1));
   result:=jsonb_set(result,ARRAY[winner],to_jsonb(coalesce((result->>winner)::bigint,0)+1));
 END LOOP;
 RETURN result;
END $$;

CREATE FUNCTION b08b_quarantine(oid uuid,fact jsonb,why text) RETURNS text LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 INSERT INTO b08b_quarantine VALUES(tenant_key(),account_key(),oid,fact,why) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN 'quarantined'; END IF;
 UPDATE b08_work SET discrepancy=discrepancy OR why NOT IN ('INCOMPLETE_FEES','INCOMPLETE_TERMINAL'),lane='reconcile' WHERE tenant_id=tenant_key() AND account_id=account_key() AND order_id=oid;
 UPDATE venue_order SET state='unknown',updated_at=clock_timestamp() WHERE tenant_id=tenant_key() AND account_id=account_key() AND order_id=oid;
 UPDATE account SET version=version+1 WHERE tenant_id=tenant_key() AND account_id=account_key();
 PERFORM b08_event('b08b.accounting.quarantined',jsonb_build_object('orderId',oid,'reason',why));
 RETURN 'quarantined';
END $$;

-- Exact journal writer is private to the restricted financial routines.
CREATE FUNCTION b08b_post(source text,kind text,fid uuid,lines jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE jid uuid:=gen_random_uuid(); line jsonb; num integer:=0;
BEGIN
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(lines) WHERE (value->>'delta')::numeric<>0) THEN RETURN; END IF;
 INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,fill_id,effective_at,recorded_at,request_hash)
 VALUES(tenant_key(),account_key(),jid,source,kind,fid,coalesce((SELECT occurred_at FROM fill WHERE tenant_id=tenant_key() AND account_id=account_key() AND fill_id=fid),transaction_timestamp()),transaction_timestamp(),
 encode(sha256(convert_to(lines::text,'UTF8')),'hex'));
 FOR line IN SELECT value FROM jsonb_array_elements(lines) WHERE (value->>'delta')::numeric<>0 LOOP
   num:=num+1;
   INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
   VALUES(tenant_key(),account_key(),jid,num,line->>'book','USD',(line->>'delta')::numeric);
 END LOOP;
END $$;

CREATE FUNCTION b08b_account(oid uuid,fact jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); o venue_order; i intent; w b08_work; receipt b08b_receipt; raw b08_execution_fact;
 fid uuid:=gen_random_uuid(); child_row child_plan; sl uuid; plan jsonb; awarded jsonb; grants jsonb; item record;
 fee numeric; gross numeric:=0; basis numeric:=0; cost numeric; raw_gross numeric;
 spent numeric; qty bigint; cumulative bigint; lots_left bigint; lot record; take bigint; consumed numeric;
 alloc_fee numeric; fee_cents numeric; fee_residual bigint; fee_map jsonb:='{}'; cost_map jsonb:='{}'; lines jsonb; previous_time timestamptz; latest_key text; k bigint; win text; total_raw numeric; seq_awards jsonb; award_one jsonb;
BEGIN
 SELECT * INTO STRICT o FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 SELECT * INTO STRICT i FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=o.intent_id;
 SELECT * INTO STRICT w FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF jsonb_typeof(fact) IS DISTINCT FROM 'object' OR octet_length(fact::text)>3000
 OR fact->>'kind' IS DISTINCT FROM 'execution' OR fact->>'mode' IS DISTINCT FROM a.mode::text
 OR fact->>'clientId' IS DISTINCT FROM o.client_id OR fact->>'specId' IS DISTINCT FROM o.spec_id::text
 OR jsonb_typeof(fact->'eventId') IS DISTINCT FROM 'string' OR NOT coalesce(fact->>'eventId' ~ '^[A-Za-z0-9_.:-]{1,120}$',false)
 OR fact - ARRAY['kind','mode','clientId','specId','eventId','executionId','lots','price','occurredAt','feesComplete','fees'] <> '{}'::jsonb
 THEN RAISE EXCEPTION 'invalid financial observation'; END IF;
 IF NOT coalesce(jsonb_typeof(fact->'executionId')='string' AND fact->>'executionId' ~ '^[A-Za-z0-9_.:-]{1,120}$'
 AND jsonb_typeof(fact->'lots')='string' AND fact->>'lots' ~ '^[1-9][0-9]{0,18}$'
 AND jsonb_typeof(fact->'price')='string' AND fact->>'price' ~ '^[0-9]{1,18}([.][0-9]{1,2})?$'
 AND (fact->>'price')::numeric>0 AND jsonb_typeof(fact->'occurredAt')='number' AND fact->>'occurredAt' ~ '^[0-9]{1,15}$',false)
 THEN RAISE EXCEPTION 'invalid fill units'; END IF;
 fact:=jsonb_set(fact,'{price}',to_jsonb(trim_scale((fact->>'price')::numeric)::text));
 IF jsonb_typeof(fact->'fees')='array' AND jsonb_array_length(fact->'fees')=1
 AND coalesce(fact#>>'{fees,0,charge}' ~ '^-?(0|[1-9][0-9]{0,17})([.][0-9]{1,2})?$',false) THEN
   fact:=jsonb_set(fact,'{fees,0,charge}',to_jsonb(trim_scale((fact#>>'{fees,0,charge}')::numeric)::text));
 END IF;
 SELECT * INTO receipt FROM b08b_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND execution_id=fact->>'executionId';
 IF FOUND THEN
   IF receipt.document - 'eventId'=fact - 'eventId' OR
      (fact->'feesComplete' IS DISTINCT FROM 'true'::jsonb AND
       (receipt.document->>'clientId',receipt.document->>'executionId',receipt.document->>'lots',receipt.document->>'price',receipt.document->>'occurredAt')=
       (fact->>'clientId',fact->>'executionId',fact->>'lots',fact->>'price',fact->>'occurredAt')) THEN RETURN 'duplicate'; END IF;
   RETURN b08b_quarantine(oid,fact,'CONFLICTING_EXECUTION');
 END IF;
 INSERT INTO b08_observation(tenant_id,account_id,order_id,event) VALUES(a.tenant_id,a.account_id,oid,fact) ON CONFLICT DO NOTHING;
 SELECT * INTO raw FROM b08_execution_fact WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND execution_id=fact->>'executionId';
 IF FOUND AND (raw.order_id,raw.lots,raw.price,raw.occurred_at) IS DISTINCT FROM
 (oid,(fact->>'lots')::bigint,(fact->>'price')::numeric,(fact->>'occurredAt')::bigint) THEN
   RETURN b08b_quarantine(oid,fact,'CONFLICTING_RAW_EXECUTION'); END IF;
 IF o.state IN ('rejected','expired','canceled') OR w.lane='done'
 OR w.submit_cut IS NULL OR (fact->>'occurredAt')::bigint<w.submit_cut OR o.epoch=0 OR w.discrepancy
 OR EXISTS(SELECT FROM b08b_terminal WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
 OR (i.side=1 AND (fact->>'price')::numeric>(i.order_terms->>'entryCeiling')::numeric)
 OR (fact->>'lots')::numeric+(SELECT coalesce(sum(lots),0) FROM b08_execution_fact
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid AND execution_id<>fact->>'executionId')>i.lots
 THEN RETURN b08b_quarantine(oid,fact,'INVALID_RAW_EXECUTION'); END IF;
 INSERT INTO b08_execution_fact VALUES(a.tenant_id,a.account_id,fact->>'executionId',oid,(fact->>'lots')::bigint,
 (fact->>'price')::numeric,(fact->>'occurredAt')::bigint) ON CONFLICT DO NOTHING;
 IF fact->'feesComplete' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(fact->'fees') IS DISTINCT FROM 'array'
 THEN RETURN b08b_quarantine(oid,fact,'INCOMPLETE_FEES'); END IF;
 IF jsonb_array_length(fact->'fees')<>1 OR fact#>>'{fees,0,ccy}' IS DISTINCT FROM 'USD'
 OR (fact#>'{fees,0}') - ARRAY['ccy','charge'] <> '{}'::jsonb
 OR NOT coalesce(jsonb_typeof(fact#>'{fees,0,charge}')='string' AND fact#>>'{fees,0,charge}' ~ '^-?(0|[1-9][0-9]{0,17})([.][0-9]{1,2})?$',false)
 THEN RETURN b08b_quarantine(oid,fact,'UNSUPPORTED_FEE'); END IF;
 fee:=(fact#>>'{fees,0,charge}')::numeric;
 qty:=(fact->>'lots')::bigint;
 SELECT * INTO raw FROM b08_execution_fact WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND execution_id=fact->>'executionId';
 IF FOUND AND (raw.order_id,raw.lots,raw.price,raw.occurred_at) IS DISTINCT FROM
 (oid,qty,(fact->>'price')::numeric,(fact->>'occurredAt')::bigint) THEN
   RETURN b08b_quarantine(oid,fact,'CONFLICTING_RAW_EXECUTION'); END IF;
 SELECT occurred_at,source_key INTO previous_time,latest_key FROM fill
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id ORDER BY occurred_at DESC,source_key DESC LIMIT 1;
 SELECT coalesce(sum(lots),0) INTO cumulative FROM fill WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF fact->>'kind'='execution' AND coalesce(fact->>'price' ~ '^[0-9]{1,18}([.][0-9]{1,2})?$',false) THEN
   fact:=jsonb_set(fact,'{price}',to_jsonb(trim_scale((fact->>'price')::numeric)::text));
 END IF;
 IF EXISTS(SELECT FROM b08_observation old WHERE old.tenant_id=a.tenant_id AND old.account_id=a.account_id
 AND old.order_id=oid AND old.event->>'eventId'=fact->>'eventId' AND old.event-'eventId'<>fact-'eventId'
 AND old.event->'feesComplete'='true'::jsonb) THEN
   PERFORM b08b_quarantine(oid,fact,'EVENT_ID_CONFLICT');
   IF fact->>'kind'='execution' AND NOT fact ? 'feesComplete' AND NOT fact ? 'fees' THEN RETURN 'unknown'; END IF;
   RETURN 'quarantined';
 END IF;
 IF (i.side=1 AND (fact->>'price')::numeric>(i.order_terms->>'entryCeiling')::numeric) OR w.submit_cut IS NULL OR (fact->>'occurredAt')::bigint<w.submit_cut OR o.epoch=0 OR w.discrepancy
 OR (to_timestamp((fact->>'occurredAt')::bigint/1000.0),'b08b:'||(fact->>'executionId'))<(previous_time,latest_key) OR cumulative+qty>i.lots OR qty>100000
 OR EXISTS(SELECT FROM b08b_terminal WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
 THEN RETURN b08b_quarantine(oid,fact,'CHRONOLOGY_OR_OBLIGATION'); END IF;
 SELECT coalesce(jsonb_object_agg(bot_id::text,planned_lots),'{}') INTO plan FROM child_plan
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=i.intent_id;
 SELECT coalesce(jsonb_object_agg(bot_id::text,n),'{}') INTO awarded FROM
 (SELECT cp.bot_id,sum(fa.lots) n FROM fill_alloc fa JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
 WHERE fa.tenant_id=a.tenant_id AND fa.account_id=a.account_id AND fa.intent_id=i.intent_id GROUP BY cp.bot_id) q;
 IF (SELECT count(*) FROM jsonb_each(plan))<>(SELECT count(*) FROM child_plan WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=i.intent_id)
 OR (SELECT sum(value::numeric) FROM jsonb_each_text(plan))<>i.lots
 THEN RETURN b08b_quarantine(oid,fact,'INVALID_CHILD_PLAN'); END IF;
 grants:=b08b_awards(plan,awarded,qty);
 -- Fee quanta are floored by absolute notional, then residual cents awarded
 -- by fractional remainder and stable bot identity, with rebate sign restored.
 fee_cents:=abs(fee)*100;
 SELECT fee_cents-coalesce(sum(div(fee_cents*value::numeric,qty)),0) INTO fee_residual FROM jsonb_each_text(grants);
 FOR item IN SELECT key,value::bigint n, div(fee_cents*value::numeric,qty) cents,
   row_number() OVER(ORDER BY mod(fee_cents*value::numeric,qty) DESC,key) rank
   FROM jsonb_each_text(grants) LOOP
   fee_map:=jsonb_set(fee_map,ARRAY[item.key],to_jsonb(trim_scale(sign(fee)*(item.cents+CASE WHEN item.rank<=fee_residual THEN 1 ELSE 0 END)/100)));
 END LOOP;
 -- A parent settles cumulative raw notional to cents. Award each next cent
 -- delta alongside its deterministic lot, so child cents sum to parent cash
 -- for any batching of this execution price stream.
 SELECT coalesce(sum(b.gross),0) INTO total_raw FROM b08b_basis b JOIN fill_alloc fa USING(tenant_id,account_id,fill_id,slice_id)
 WHERE b.tenant_id=a.tenant_id AND b.account_id=a.account_id AND fa.intent_id=i.intent_id;
 seq_awards:=awarded;
 FOR k IN 1..qty LOOP
   award_one:=b08b_awards(plan,seq_awards,1);
   SELECT key INTO STRICT win FROM jsonb_each(award_one);
   cost:=b08b_money(total_raw+k*(fact->>'price')::numeric*0.001)-b08b_money(total_raw+(k-1)*(fact->>'price')::numeric*0.001);
   cost_map:=jsonb_set(cost_map,ARRAY[win],to_jsonb(coalesce((cost_map->>win)::numeric,0)+cost));
   seq_awards:=jsonb_set(seq_awards,ARRAY[win],to_jsonb(coalesce((seq_awards->>win)::bigint,0)+1));
 END LOOP;
 spent:=b08b_money(total_raw+qty*(fact->>'price')::numeric*0.001)-b08b_money(total_raw);
 IF i.side=1 THEN
   SELECT remaining INTO cost FROM reservation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid;
   IF spent+greatest(fee,0)>cost OR cost IS NULL OR cost-spent-greatest(fee,0)<
      (i.lots-cumulative-qty)*(SELECT initial/i.lots FROM reservation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid) THEN RETURN b08b_quarantine(oid,fact,'RESERVE_SHORTFALL'); END IF;
 ELSE
   IF EXISTS(SELECT FROM jsonb_each_text(grants) g WHERE g.value::numeric>
     (SELECT coalesce(sum(l.remaining_lots),0) FROM open_lot l JOIN b08b_basis provenance USING(tenant_id,account_id,fill_id,slice_id) JOIN fill_alloc fa USING(tenant_id,account_id,fill_id,slice_id)
       JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id) JOIN fill f USING(tenant_id,account_id,fill_id)
      WHERE l.tenant_id=a.tenant_id AND l.account_id=a.account_id AND cp.bot_id=g.key::uuid AND f.spec_id=i.spec_id AND f.side=1))
   THEN RETURN b08b_quarantine(oid,fact,'UNOWNED_EXIT'); END IF;
 END IF;
 INSERT INTO b08_execution_fact VALUES(a.tenant_id,a.account_id,fact->>'executionId',oid,qty,(fact->>'price')::numeric,(fact->>'occurredAt')::bigint) ON CONFLICT DO NOTHING;
 INSERT INTO fill VALUES(a.tenant_id,a.account_id,fid,'b08b:'||(fact->>'executionId'),oid,i.spec_id,i.side,qty,(fact->>'price')::numeric,
   'net',to_timestamp((fact->>'occurredAt')::bigint/1000.0),transaction_timestamp());
 INSERT INTO fill_fee VALUES(a.tenant_id,a.account_id,fid,'USD',fee);
 FOR item IN SELECT key,value::bigint n FROM jsonb_each_text(grants) ORDER BY key LOOP
   SELECT * INTO STRICT child_row FROM child_plan WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=i.intent_id AND bot_id=item.key::uuid;
   sl:=gen_random_uuid();raw_gross:=item.n*(fact->>'price')::numeric*0.001;
   cost:=(cost_map->>item.key)::numeric;gross:=gross+cost;
   INSERT INTO fill_alloc VALUES(a.tenant_id,a.account_id,fid,sl,i.intent_id,child_row.child_id,'child',item.n);
   INSERT INTO b08b_basis VALUES(a.tenant_id,a.account_id,fid,sl,raw_gross,cost);
   alloc_fee:=(fee_map->>item.key)::numeric;
   INSERT INTO fee_alloc VALUES(a.tenant_id,a.account_id,fid,sl,'USD',alloc_fee);
   IF i.side=1 THEN
     INSERT INTO open_lot VALUES(a.tenant_id,a.account_id,fid,sl,item.n,cost);
   ELSE
     lots_left:=item.n;
     FOR lot IN SELECT l.*,f.occurred_at,f.source_key,fa.lots original_lots,b.settled original_basis FROM open_lot l JOIN b08b_basis provenance USING(tenant_id,account_id,fill_id,slice_id) JOIN fill f USING(tenant_id,account_id,fill_id)
       JOIN b08b_basis b USING(tenant_id,account_id,fill_id,slice_id) JOIN fill_alloc fa USING(tenant_id,account_id,fill_id,slice_id) JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
       WHERE l.tenant_id=a.tenant_id AND l.account_id=a.account_id AND cp.bot_id=item.key::uuid AND f.side=1 AND f.spec_id=i.spec_id
       AND l.remaining_lots>0 ORDER BY f.occurred_at,f.source_key,l.fill_id,l.slice_id LOOP
       take:=least(lots_left,lot.remaining_lots);
       -- Keep the final residual in the remaining lot. The last close consumes it exactly.
       consumed:=CASE WHEN take=lot.remaining_lots THEN lot.remaining_basis
         ELSE lot.remaining_basis-b08b_ratio_money(lot.original_basis*(lot.remaining_lots-take),lot.original_lots) END;
       basis:=basis+consumed;
       INSERT INTO lot_match VALUES(a.match_generation,a.tenant_id,a.account_id,fid,sl,lot.fill_id,lot.slice_id,take,consumed,
         b08b_ratio_money(cost*(item.n-lots_left+take),item.n)-b08b_ratio_money(cost*(item.n-lots_left),item.n)-consumed);
       UPDATE open_lot SET remaining_lots=remaining_lots-take,remaining_basis=remaining_basis-consumed
         WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND fill_id=lot.fill_id AND slice_id=lot.slice_id;
       lots_left:=lots_left-take;EXIT WHEN lots_left=0;
     END LOOP;
     IF lots_left<>0 THEN RAISE EXCEPTION 'FIFO inventory invariant'; END IF;
   END IF;
 END LOOP;
 IF i.side=1 THEN
   lines:=jsonb_build_array(jsonb_build_object('book','inventory','delta',gross),jsonb_build_object('book','reserved','delta',-gross));
 ELSE
   lines:=jsonb_build_array(jsonb_build_object('book','available','delta',gross),jsonb_build_object('book','inventory','delta',-basis),
     jsonb_build_object('book','realized','delta',basis-gross));
 END IF;
 PERFORM b08b_post('b08b:trade:'||fid,'trade',fid,lines);
 IF fee<>0 THEN
   PERFORM b08b_post('b08b:fee:'||fid,'fee',fid,jsonb_build_array(jsonb_build_object('book','fees','delta',fee),
     jsonb_build_object('book',CASE WHEN i.side=1 AND fee>0 THEN 'reserved' ELSE 'available' END,'delta',-fee)));
 END IF;
 UPDATE reservation SET remaining=remaining-CASE WHEN i.side=1 THEN gross+greatest(fee,0) ELSE qty END
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid;
 INSERT INTO b08b_receipt VALUES(a.tenant_id,a.account_id,fact->>'executionId',fact,fid);
 INSERT INTO position VALUES(a.tenant_id,a.account_id,'a0500000-0000-4000-8000-000000000001','net',i.side*qty,CASE WHEN i.side=1 THEN gross ELSE -basis END,a.next_event)
 ON CONFLICT(tenant_id,account_id,instrument_id,leg) DO UPDATE SET signed_lots=position.signed_lots+EXCLUDED.signed_lots,
 cost=position.cost+EXCLUDED.cost,asof_seq=EXCLUDED.asof_seq;
 UPDATE venue_order SET state=CASE WHEN cumulative+qty=i.lots THEN 'filled' ELSE 'partial' END,updated_at=clock_timestamp()
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08b.fill.accounted',jsonb_build_object('fillId',fid,'orderId',oid,'executionId',fact->>'executionId'));
 RETURN 'accounted';
END $$;

CREATE FUNCTION b08b_terminal(oid uuid,fact jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); o venue_order; i intent; w b08_work; terminal b08b_terminal; cum numeric; ids jsonb; remaining numeric;
BEGIN
 SELECT * INTO STRICT o FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 SELECT * INTO STRICT i FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=o.intent_id;
 SELECT * INTO STRICT w FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF jsonb_typeof(fact) IS DISTINCT FROM 'object' OR octet_length(fact::text)>30000
 OR fact->>'mode' IS DISTINCT FROM a.mode::text OR fact->>'clientId' IS DISTINCT FROM o.client_id
 OR fact->>'specId' IS DISTINCT FROM o.spec_id::text OR fact->>'kind' IS DISTINCT FROM 'terminal'
 OR fact - ARRAY['kind','mode','clientId','specId','eventId','state','cumulativeLots','executionIds','feesComplete','quiesced'] <> '{}'::jsonb
 THEN RAISE EXCEPTION 'invalid terminal evidence'; END IF;
 SELECT * INTO terminal FROM b08b_terminal WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF FOUND THEN
   IF terminal.document-'eventId'=fact-'eventId' THEN RETURN 'duplicate'; END IF;
   RETURN b08b_quarantine(oid,fact,'CONFLICTING_TERMINAL'); END IF;
 SELECT coalesce(sum(f.lots),0),coalesce(jsonb_agg(r.execution_id ORDER BY r.execution_id),'[]') INTO cum,ids
 FROM fill f JOIN b08b_receipt r USING(tenant_id,account_id,fill_id)
 WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.order_id=oid;
 IF w.submit_cut IS NULL OR w.discrepancy OR fact->'quiesced' IS DISTINCT FROM 'true'::jsonb
 OR fact->'feesComplete' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(fact->'executionIds') IS DISTINCT FROM 'array'
 OR NOT coalesce(fact->>'cumulativeLots' ~ '^[0-9]{1,19}$',false) OR (fact->>'cumulativeLots')::numeric<>cum
 OR ids IS DISTINCT FROM (SELECT coalesce(jsonb_agg(value ORDER BY value),'[]') FROM jsonb_array_elements(fact->'executionIds'))
 OR EXISTS(SELECT FROM b08_execution_fact raw LEFT JOIN b08b_receipt r USING(tenant_id,account_id,execution_id)
   WHERE raw.tenant_id=a.tenant_id AND raw.account_id=a.account_id AND raw.order_id=oid AND r.execution_id IS NULL)
 OR NOT coalesce((fact->>'state'='filled' AND cum=i.lots) OR (fact->>'state'='canceled' AND cum<i.lots),false)
 THEN RETURN b08b_quarantine(oid,fact,'INCOMPLETE_TERMINAL'); END IF;
 SELECT r.remaining INTO STRICT remaining FROM reservation r WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND r.reserve_id=oid;
 IF remaining>0 AND i.side=1 THEN
   PERFORM b08b_post('b08b:terminal:'||oid,'release',NULL,jsonb_build_array(
     jsonb_build_object('book','reserved','delta',-remaining),jsonb_build_object('book','available','delta',remaining)));
 END IF;
 UPDATE reservation SET remaining=0 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid;
 INSERT INTO b08b_terminal VALUES(a.tenant_id,a.account_id,oid,fact);
 INSERT INTO b08_observation(tenant_id,account_id,order_id,event) VALUES(a.tenant_id,a.account_id,oid,fact) ON CONFLICT DO NOTHING;
 UPDATE venue_order SET state=fact->>'state',updated_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE b08_work SET lane='done' WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08b.order.reconciled',jsonb_build_object('orderId',oid));
 RETURN fact->>'state';
END $$;

ALTER FUNCTION b08_observe(uuid,jsonb) RENAME TO b08a_observe;
CREATE FUNCTION b08_observe(oid uuid,fact jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); current_state text;
BEGIN
 SELECT state INTO STRICT current_state FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF jsonb_typeof(fact) IS DISTINCT FROM 'object' OR octet_length(fact::text)>30000
 OR fact->>'mode' IS DISTINCT FROM a.mode::text OR fact->>'specId' IS DISTINCT FROM 'a0500000-0000-4000-8000-000000000002'
 OR fact->>'clientId' IS DISTINCT FROM (SELECT client_id FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
 OR jsonb_typeof(fact->'eventId') IS DISTINCT FROM 'string' OR NOT coalesce(fact->>'eventId' ~ '^[A-Za-z0-9_.:-]{1,120}$',false)
 THEN RAISE EXCEPTION 'uncorrelated simulator evidence'; END IF;
 IF fact->>'kind'='execution' AND coalesce(fact->>'price' ~ '^[0-9]{1,18}([.][0-9]{1,2})?$',false) THEN
   fact:=jsonb_set(fact,'{price}',to_jsonb(trim_scale((fact->>'price')::numeric)::text));
 END IF;
 IF EXISTS(SELECT FROM b08_observation old WHERE old.tenant_id=a.tenant_id AND old.account_id=a.account_id AND old.order_id=oid
 AND old.event->>'eventId'=fact->>'eventId' AND old.event<>fact
 AND NOT (fact->>'kind'='execution' AND old.event->>'kind'='execution'
   AND (old.event->'feesComplete' IS DISTINCT FROM 'true'::jsonb OR fact->'feesComplete' IS DISTINCT FROM 'true'::jsonb)
   AND (old.event->>'executionId',old.event->>'lots',old.event->>'price',old.event->>'occurredAt')=
       (fact->>'executionId',fact->>'lots',fact->>'price',fact->>'occurredAt'))
 AND NOT (fact->>'kind'='execution' AND old.event->'feesComplete'='true'::jsonb
    AND old.event-'eventId'-'price'-'fees'=fact-'eventId'-'price'-'fees'
    AND (old.event->>'price')::numeric=(fact->>'price')::numeric AND
      (old.event#>>'{fees,0,charge}')::numeric=(fact#>>'{fees,0,charge}')::numeric
    AND old.event#>>'{fees,0,ccy}'=fact#>>'{fees,0,ccy}'))
 THEN
   PERFORM b08b_quarantine(oid,fact,'EVENT_ID_CONFLICT');
   IF fact->>'kind'='execution' AND NOT fact ? 'feesComplete' AND NOT fact ? 'fees' THEN RETURN 'unknown'; END IF;
   RETURN 'quarantined';
 END IF;
 IF fact->>'kind'='execution' AND (fact ? 'fees' OR fact ? 'feesComplete') THEN RETURN b08b_account(oid,fact); END IF;
 IF fact->>'kind'='terminal' THEN RETURN b08b_terminal(oid,fact); END IF;
 IF fact->>'kind'='execution' AND EXISTS(SELECT FROM fill WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
 THEN RETURN b08b_account(oid,fact||jsonb_build_object('feesComplete',false)); END IF;
 IF EXISTS(SELECT FROM fill WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid) THEN
   -- ACKs and incomplete status updates never regress accounted quantity.
   IF fact->>'kind' IN ('ack','inconclusive') AND
      fact->>'clientId'=(SELECT client_id FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
      AND fact->>'mode'=a.mode::text AND fact->>'specId'='a0500000-0000-4000-8000-000000000002'
      AND fact - ARRAY['kind','mode','clientId','specId','eventId']='{}'::jsonb THEN
     INSERT INTO b08_observation(tenant_id,account_id,order_id,event) VALUES(a.tenant_id,a.account_id,oid,fact) ON CONFLICT DO NOTHING;
     SELECT state INTO current_state FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
     RETURN current_state;
   END IF;
   RETURN b08b_quarantine(oid,fact,'LATE_OR_INCOMPLETE_FACT');
 END IF;
 IF fact->>'kind'='definitive_rejection' AND EXISTS(SELECT FROM intent i JOIN venue_order o USING(tenant_id,account_id,intent_id)
 WHERE i.tenant_id=a.tenant_id AND i.account_id=a.account_id AND o.order_id=oid AND i.side=-1) THEN
   IF fact->>'mode' IS DISTINCT FROM a.mode::text OR fact->>'specId' IS DISTINCT FROM 'a0500000-0000-4000-8000-000000000002'
   OR fact->>'clientId' IS DISTINCT FROM (SELECT client_id FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
   OR fact-ARRAY['kind','mode','clientId','specId','eventId']<>'{}'::jsonb THEN RAISE EXCEPTION 'invalid sell rejection'; END IF;
   IF EXISTS(SELECT FROM b08_work w JOIN venue_order o USING(tenant_id,account_id,order_id)
     WHERE w.tenant_id=a.tenant_id AND w.account_id=a.account_id AND w.order_id=oid AND w.submit_cut IS NOT NULL
     AND NOT w.discrepancy AND o.state IN ('submitting','unknown','rejected'))
   AND NOT EXISTS(SELECT FROM b08_observation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid
      AND event->>'kind' IN ('execution','ack')) THEN
     INSERT INTO b08_observation(tenant_id,account_id,order_id,event) VALUES(a.tenant_id,a.account_id,oid,fact) ON CONFLICT DO NOTHING;
     IF NOT FOUND THEN RETURN 'rejected'; END IF;
     UPDATE reservation SET remaining=0 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid;
     UPDATE venue_order SET state='rejected' WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
     UPDATE b08_work SET lane='done' WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
     UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
     PERFORM b08_event('b08b.exit.rejected',jsonb_build_object('orderId',oid)); RETURN 'rejected';
   END IF;
   RETURN b08b_quarantine(oid,fact,'UNPROVEN_REJECTION');
 END IF;
 RETURN b08a_observe(oid,fact);
END $$;

CREATE FUNCTION b08b_bind_exit(rid uuid,cut bigint) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); s b07_decision; h b07_hold; p risk_policy; x jsonb; free_lots numeric; held numeric;
 oid uuid:=gen_random_uuid(); child uuid:=gen_random_uuid(); terms jsonb; existing uuid;
BEGIN
 SELECT o.order_id INTO existing FROM venue_order o JOIN intent i USING(tenant_id,account_id,intent_id)
 WHERE o.tenant_id=a.tenant_id AND o.account_id=a.account_id AND i.risk_id=rid;
 IF FOUND THEN RETURN existing; END IF;
 SELECT * INTO STRICT s FROM b07_decision WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid;
 SELECT * INTO STRICT h FROM b07_hold WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid;
 SELECT * INTO STRICT p FROM risk_policy WHERE tenant_id=a.tenant_id AND account_id=a.account_id ORDER BY revision DESC LIMIT 1;
 x:=s.result->'execution';
 IF a.state NOT IN ('ready','paused') OR x->>'profile' IS DISTINCT FROM 'b08.synthetic-sell.1' OR h.signed_lots>=0 OR a.version<>(s.result->>'accountVersion')::bigint+1
 OR x->>'mode' IS DISTINCT FROM a.mode::text OR x->>'memberId' IS DISTINCT FROM member_key()::text
 OR p.policy_id::text IS DISTINCT FROM s.result->>'policyId' OR p.limits IS DISTINCT FROM x->'policy'
 OR p.revision::text IS DISTINCT FROM s.result->>'policyRevision' OR p.limits->'allowProtectiveReduction' IS DISTINCT FROM 'true'::jsonb
 OR p.effective_at>to_timestamp(cut/1000.0)
 OR cut IS NULL OR cut<(s.result->>'at')::bigint OR cut>=(x->>'until')::bigint OR h.cash_usd<>0
 OR x->>'specId' IS DISTINCT FROM 'a0500000-0000-4000-8000-000000000002' OR x->>'specRevision' IS DISTINCT FROM '1'
 OR NOT EXISTS(SELECT FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=h.bot_id AND spec_id=(x->>'specId')::uuid)
 OR EXISTS(SELECT FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND (discrepancy OR lane='reconcile'))
 THEN RAISE EXCEPTION 'exit approval not dispatchable'; END IF;
 SELECT coalesce(sum(l.remaining_lots),0) INTO free_lots FROM open_lot l JOIN b08b_basis provenance USING(tenant_id,account_id,fill_id,slice_id)
 JOIN fill f USING(tenant_id,account_id,fill_id) JOIN fill_alloc fa USING(tenant_id,account_id,fill_id,slice_id)
 JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
 WHERE l.tenant_id=a.tenant_id AND l.account_id=a.account_id AND cp.bot_id=h.bot_id AND f.spec_id=(x->>'specId')::uuid AND f.side=1;
 SELECT coalesce(sum(r.remaining),0) INTO held FROM reservation r JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
 WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND r.kind='exit_lots' AND cp.bot_id=h.bot_id;
 SELECT held+coalesce(-sum(bh.signed_lots),0) INTO held FROM b07_hold bh
 WHERE bh.tenant_id=a.tenant_id AND bh.account_id=a.account_id AND bh.bot_id=h.bot_id AND bh.signed_lots<0 AND bh.risk_id<>rid
 AND NOT EXISTS(SELECT FROM intent i WHERE (i.tenant_id,i.account_id,i.risk_id)=(bh.tenant_id,bh.account_id,bh.risk_id))
 AND NOT EXISTS(SELECT FROM b08b_recovered r WHERE (r.tenant_id,r.account_id,r.risk_id,r.bot_id)=(bh.tenant_id,bh.account_id,bh.risk_id,bh.bot_id));
 IF -h.signed_lots>free_lots-held THEN RAISE EXCEPTION 'exit inventory unavailable'; END IF;
 terms:=jsonb_build_object('profile','b08.synthetic-sell.1','mode',a.mode,'memberId',member_key()::text,
 'clientId','sim-'||oid,'specId',x->>'specId','specRevision',1,'side','sell','lots',(-h.signed_lots)::text,
 'until',x->'until','accountVersion',(a.version+1)::text,'pauseEpoch',a.entry_epoch::text,'cashUSD','0');
 INSERT INTO risk_decision VALUES(a.tenant_id,a.account_id,rid,s.request_key,s.request_hash,p.policy_id,a.version-1,true,s.result->>'reason',
 s.result->>'snapshotHash',to_timestamp((s.result->>'at')::bigint/1000.0));
 INSERT INTO intent VALUES(a.tenant_id,a.account_id,oid,rid,true,(x->>'specId')::uuid,-1,-h.signed_lots,'net',true,terms,to_timestamp(cut/1000.0));
 INSERT INTO child_plan VALUES(a.tenant_id,a.account_id,oid,child,h.bot_id,NULL,-h.signed_lots);
 INSERT INTO reservation VALUES(a.tenant_id,a.account_id,oid,oid,'exit_lots',NULL,-h.signed_lots,-h.signed_lots,child);
 INSERT INTO venue_order VALUES(a.tenant_id,a.account_id,oid,oid,(x->>'specId')::uuid,terms->>'clientId',NULL,'ready',0,transaction_timestamp());
 INSERT INTO b08_work(tenant_id,account_id,order_id,lane,last_cut) VALUES(a.tenant_id,a.account_id,oid,'submit',cut);
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08b.exit.ready',jsonb_build_object('orderId',oid));
 RETURN oid;
END $$;

ALTER FUNCTION b08_prepare(uuid,uuid,bigint,bigint) RENAME TO b08a_prepare;
CREATE FUNCTION b08_prepare(oid uuid,h uuid,e bigint,cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); o venue_order; i intent; w b08_work; available numeric; held numeric; b uuid; action text; next_state text;
BEGIN
 SELECT * INTO STRICT o FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 SELECT * INTO STRICT i FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=o.intent_id;
 IF i.side=1 AND o.state NOT IN ('filled','partial','canceled') THEN RETURN b08a_prepare(oid,h,e,cut); END IF;
 SELECT * INTO STRICT w FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF h IS NULL OR w.holder IS DISTINCT FROM h OR e IS NULL OR w.epoch IS DISTINCT FROM e OR w.lease_until<=clock_timestamp()
 OR cut IS NULL OR cut<w.last_cut THEN RAISE EXCEPTION 'STALE_EPOCH or clock'; END IF;
 IF w.lane='done' THEN RAISE EXCEPTION 'terminal work'; END IF;
 IF o.state='ready' AND i.side=-1 THEN
   SELECT bot_id INTO STRICT b FROM child_plan WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=i.intent_id;
   SELECT coalesce(sum(l.remaining_lots),0) INTO available FROM open_lot l JOIN b08b_basis provenance USING(tenant_id,account_id,fill_id,slice_id) JOIN fill f USING(tenant_id,account_id,fill_id)
   JOIN fill_alloc fa USING(tenant_id,account_id,fill_id,slice_id) JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
   WHERE l.tenant_id=a.tenant_id AND l.account_id=a.account_id AND cp.bot_id=b AND f.spec_id=i.spec_id AND f.side=1;
   SELECT coalesce(sum(r.remaining),0) INTO held FROM reservation r JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
   WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND cp.bot_id=b AND r.kind='exit_lots';
   IF member_key()::text IS DISTINCT FROM i.order_terms->>'memberId' THEN RAISE EXCEPTION 'exit authority changed'; END IF;
   IF cut>=(i.order_terms->>'until')::bigint OR w.discrepancy OR available<held
   OR a.state NOT IN ('ready','paused')
   OR EXISTS(SELECT FROM b08_work other WHERE other.tenant_id=a.tenant_id AND other.account_id=a.account_id
       AND other.order_id<>oid AND (other.discrepancy OR other.lane='reconcile'))
   OR NOT EXISTS(SELECT FROM risk_decision rd JOIN risk_policy p USING(tenant_id,account_id,policy_id)
       WHERE rd.tenant_id=a.tenant_id AND rd.account_id=a.account_id AND rd.risk_id=i.risk_id
       AND p.policy_id=(SELECT policy_id FROM risk_policy WHERE tenant_id=a.tenant_id AND account_id=a.account_id ORDER BY revision DESC LIMIT 1)
       AND p.effective_at<=to_timestamp(cut/1000.0) AND p.limits->'allowProtectiveReduction'='true'::jsonb
       AND (p.limits#>>'{stamp,availableAt}')::bigint<=cut AND cut<(p.limits#>>'{stamp,validUntil}')::bigint)
   OR NOT EXISTS(SELECT FROM reservation r WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND r.reserve_id=oid
     AND r.kind='exit_lots' AND r.remaining=i.lots AND r.remaining=r.initial)
   THEN
     action:='none';next_state:='expired';
     UPDATE reservation SET remaining=0 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND reserve_id=oid;
   ELSE action:='send';next_state:='submitting'; END IF;
 ELSE
   action:='lookup';next_state:=CASE WHEN o.state='submitting' THEN 'unknown' ELSE o.state END;
 END IF;
 UPDATE b08_work SET lane=CASE WHEN action='none' THEN 'done' ELSE 'reconcile' END,last_cut=cut,
 submit_cut=CASE WHEN action='send' THEN cut ELSE submit_cut END WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE venue_order SET state=next_state,epoch=e,updated_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08b.order.'||next_state,jsonb_build_object('orderId',oid));
 RETURN jsonb_build_object('action',action,'state',next_state,'terms',i.order_terms);
END $$;

-- Recovery proves local absence of any executable intent. Holds with any bound
-- intent or discrepancy remain encumbered until their own reconciliation.
CREATE FUNCTION b08b_recover(rid uuid,why text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); h b07_hold; cash numeric:=0; added integer:=0;
BEGIN
 IF why IS NULL OR length(why) NOT BETWEEN 8 AND 200 OR why !~ '^[A-Za-z0-9 ._-]+$' THEN RAISE EXCEPTION 'recovery rationale required'; END IF;
 IF EXISTS(SELECT FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid)
 OR EXISTS(SELECT FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND discrepancy)
 THEN RAISE EXCEPTION 'obligation requires reconciliation'; END IF;
 IF NOT EXISTS(SELECT FROM b07_decision WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid)
 THEN RAISE EXCEPTION 'unknown staged obligation'; END IF;
 FOR h IN SELECT * FROM b07_hold WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid LOOP
   INSERT INTO b08b_recovered VALUES(a.tenant_id,a.account_id,rid,h.bot_id,why) ON CONFLICT DO NOTHING;
   IF FOUND THEN cash:=cash+h.cash_usd; added:=added+1; END IF;
 END LOOP;
 IF cash>0 THEN
   PERFORM b08b_post('b08b:recover:'||rid,'release',NULL,jsonb_build_array(
     jsonb_build_object('book','reserved','delta',-cash),jsonb_build_object('book','available','delta',cash)));
 END IF;
 IF added>0 THEN
   UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
   PERFORM b08_event('b08b.staged.recovered',jsonb_build_object('riskDecisionId',rid,'proof','no local intent; B01 external execution denied'));
 END IF;
 RETURN 'recovered';
END $$;

CREATE FUNCTION b08b_projection(mark jsonb,cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); cash numeric; reserved numeric; basis numeric; qty bigint; realized numeric; fees numeric; status text; mv numeric;
BEGIN
 SELECT coalesce(sum(delta) FILTER(WHERE book='available'),0),coalesce(sum(delta) FILTER(WHERE book='reserved'),0),
 -coalesce(sum(delta) FILTER(WHERE book='realized'),0),coalesce(sum(delta) FILTER(WHERE book='fees'),0)
 INTO cash,reserved,realized,fees FROM posting WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND ccy='USD';
 SELECT coalesce(sum(remaining_lots),0),coalesce(sum(remaining_basis),0) INTO qty,basis FROM open_lot
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 status:='missing';
 IF mark IS NOT NULL THEN
   IF mark-ARRAY['specId','price','availableAt','validUntil','provenance']<>'{}'::jsonb
   OR mark->>'specId' IS DISTINCT FROM 'a0500000-0000-4000-8000-000000000002'
   OR mark->>'provenance' IS DISTINCT FROM 'synthetic'
   OR NOT coalesce(jsonb_typeof(mark->'price')='string' AND mark->>'price' ~ '^[0-9]{1,18}([.][0-9]{1,2})?$'
     AND (mark->>'price')::numeric>0 AND jsonb_typeof(mark->'availableAt')='number'
     AND jsonb_typeof(mark->'validUntil')='number' AND mark->>'availableAt' ~ '^[0-9]{1,15}$'
     AND mark->>'validUntil' ~ '^[0-9]{1,15}$' AND (mark->>'availableAt')::bigint<(mark->>'validUntil')::bigint,false)
   THEN RAISE EXCEPTION 'invalid valuation mark'; END IF;
   status:=CASE WHEN (mark->>'availableAt')::bigint<=cut AND cut<(mark->>'validUntil')::bigint THEN 'fresh' ELSE 'stale' END;
 END IF;
 IF cut IS NULL OR cut<0 OR EXISTS(SELECT FROM fill WHERE tenant_id=a.tenant_id AND account_id=a.account_id
 AND occurred_at>to_timestamp(cut/1000.0))
 OR EXISTS(SELECT FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND discrepancy)
 OR EXISTS(SELECT FROM b08b_quarantine q WHERE q.tenant_id=a.tenant_id AND q.account_id=a.account_id
 AND q.reason NOT IN ('INCOMPLETE_FEES','INCOMPLETE_TERMINAL'))
 OR EXISTS(SELECT FROM b08b_quarantine q JOIN b08_work w USING(tenant_id,account_id,order_id)
   WHERE q.tenant_id=a.tenant_id AND q.account_id=a.account_id AND w.lane<>'done' AND q.reason='INCOMPLETE_TERMINAL')
 OR EXISTS(SELECT FROM b08b_quarantine q WHERE q.tenant_id=a.tenant_id AND q.account_id=a.account_id AND q.reason='INCOMPLETE_FEES'
 AND NOT EXISTS(SELECT FROM b08b_receipt r WHERE r.tenant_id=q.tenant_id AND r.account_id=q.account_id AND r.execution_id=q.event->>'executionId'))
 OR EXISTS(SELECT FROM open_lot l JOIN fill f USING(tenant_id,account_id,fill_id)
   WHERE l.tenant_id=a.tenant_id AND l.account_id=a.account_id AND l.remaining_lots>0
   AND f.spec_id<>'a0500000-0000-4000-8000-000000000002')
 OR EXISTS(SELECT FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND state IN ('submitting','unknown','cancel_pending'))
 OR EXISTS(SELECT FROM b08_execution_fact f LEFT JOIN b08b_receipt r USING(tenant_id,account_id,execution_id)
   WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND r.fill_id IS NULL) THEN status:='incomplete'; END IF;
 IF status='fresh' THEN mv:=qty*(mark->>'price')::numeric*0.001; END IF;
 RETURN jsonb_build_object('mode',a.mode,'accountVersion',a.version::text,'asOf',cut,'valuation',status,
 'cashUSD',trim_scale(cash)::text,'reservedUSD',trim_scale(reserved)::text,'lots',qty::text,'basisUSD',trim_scale(basis)::text,
 'realizedGrossUSD',trim_scale(realized)::text,'feesUSD',trim_scale(fees)::text,
 'unrealizedUSD',trim_scale(mv-basis)::text,'equityUSD',trim_scale(cash+reserved+mv)::text);
END $$;

CREATE OR REPLACE FUNCTION b07_record(p_key text,p_hash text,p_result jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b08_lock(); prior jsonb; ledger jsonb; allocation jsonb;
    rid uuid := gen_random_uuid(); jid uuid; event uuid := gen_random_uuid(); seq bigint;
    quantity bigint; bot_key uuid; amount_cash amount; amount_loss amount; total_cash numeric := 0;
    attributed numeric; held_exit numeric; has_grant boolean := false;
    spec constant uuid := 'a0500000-0000-4000-8000-000000000002';
BEGIN
    IF p_key IS NULL OR p_key !~ '^[a-zA-Z0-9_.-]{1,120}$' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
    THEN RAISE EXCEPTION 'invalid risk command'; END IF;
    prior := b07_find(p_key,p_hash);
    IF prior IS NOT NULL THEN RETURN prior; END IF;
    IF p_result->>'accountVersion' IS DISTINCT FROM locked.version::text
    THEN RAISE EXCEPTION 'risk account version changed' USING ERRCODE='40001'; END IF;
    IF p_result->>'algorithm' IS DISTINCT FROM 'spot-risk.1' OR jsonb_typeof(p_result->'allocations') IS DISTINCT FROM 'array'
        OR NOT coalesce(p_result->>'status' IN ('approved','reduced','denied','deferred'),false)
        OR NOT coalesce(p_result->>'snapshotHash' ~ '^[0-9a-f]{64}$',false)
        OR (p_result->>'latch' IS NOT NULL AND p_result->>'latch' NOT IN ('DAILY_LOSS_LIMIT','DRAWDOWN_LIMIT'))
    THEN RAISE EXCEPTION 'invalid risk result'; END IF;
    IF jsonb_array_length(p_result->'allocations') NOT BETWEEN 1 AND 100
    THEN RAISE EXCEPTION 'invalid risk allocations'; END IF;

    ledger := b07_ledger();
    INSERT INTO b07_decision VALUES(locked.tenant_id,locked.account_id,rid,p_key,p_hash,p_result);
    FOR allocation IN SELECT value FROM jsonb_array_elements(p_result->'allocations') LOOP
        quantity := (allocation->>'granted')::bigint;
        IF quantity IS NULL THEN RAISE EXCEPTION 'missing grant'; END IF;
        IF quantity=0 THEN CONTINUE; END IF;
        has_grant := true;
        IF NOT coalesce(allocation->>'status' IN ('approved','reduced'),false) OR p_result->>'policyId' IS NULL
        THEN RAISE EXCEPTION 'grant without approved policy'; END IF;
        bot_key := (allocation->>'botId')::uuid;
        amount_cash := (allocation->>'cashUSD')::amount;
        amount_loss := (allocation->>'lossUSD')::amount;
        IF NOT EXISTS(SELECT FROM bot b WHERE b.tenant_id=locked.tenant_id AND b.account_id=locked.account_id
                AND b.bot_id=bot_key AND b.spec_id=spec)
        THEN RAISE EXCEPTION 'unowned risk bot' USING ERRCODE='42501'; END IF;
        IF quantity>0 THEN
            IF locked.state<>'ready' THEN RAISE EXCEPTION 'entry paused'; END IF;
            IF (ledger->>'entryLatched')::boolean OR p_result->>'latch' IS NOT NULL
            THEN RAISE EXCEPTION 'new exposure is latched'; END IF;
            total_cash := total_cash + amount_cash;
        ELSE
            -- Read confirmed attributed inventory. Outstanding legacy exit holds
            -- are conservatively counted account-wide until R09 provides attribution.
            SELECT coalesce(sum(l.remaining_lots),0) INTO attributed FROM open_lot l
                JOIN fill f USING (tenant_id,account_id,fill_id)
                JOIN fill_alloc fa USING (tenant_id,account_id,fill_id,slice_id)
                JOIN child_plan cp USING (tenant_id,account_id,intent_id,child_id)
                WHERE l.tenant_id=locked.tenant_id AND l.account_id=locked.account_id
                AND f.spec_id=spec AND f.side=1 AND cp.bot_id=bot_key;
            SELECT coalesce(-sum(bh.signed_lots),0) INTO held_exit FROM b07_hold bh
            WHERE bh.tenant_id=locked.tenant_id AND bh.account_id=locked.account_id AND bh.bot_id=bot_key AND bh.signed_lots<0
            AND NOT EXISTS(SELECT FROM intent i WHERE (i.tenant_id,i.account_id,i.risk_id)=(bh.tenant_id,bh.account_id,bh.risk_id))
            AND NOT EXISTS(SELECT FROM b08b_recovered r WHERE (r.tenant_id,r.account_id,r.risk_id,r.bot_id)=(bh.tenant_id,bh.account_id,bh.risk_id,bh.bot_id));
            SELECT held_exit+coalesce(sum(r.remaining),0) INTO held_exit FROM reservation r
            JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
            WHERE r.tenant_id=locked.tenant_id AND r.account_id=locked.account_id AND r.kind='exit_lots' AND cp.bot_id=bot_key;
            IF -(quantity::numeric)>attributed-held_exit THEN RAISE EXCEPTION 'confirmed exit lots unavailable'; END IF;
        END IF;
        INSERT INTO b07_hold VALUES(locked.tenant_id,locked.account_id,rid,bot_key,allocation->>'targetId',
            quantity,amount_cash,amount_loss);
    END LOOP;
    IF has_grant IS DISTINCT FROM (p_result->>'status' IN ('approved','reduced'))
    THEN RAISE EXCEPTION 'inconsistent risk result'; END IF;
    IF total_cash > greatest(0,(ledger->>'cashUSD')::numeric)
    THEN RAISE EXCEPTION 'insufficient settled USD'; END IF;

    IF total_cash>0 THEN
        jid := gen_random_uuid();
        INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
            VALUES(locked.tenant_id,locked.account_id,jid,'b07:'||rid,'reserve',
                transaction_timestamp(),transaction_timestamp(),p_hash);
        INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
            VALUES(locked.tenant_id,locked.account_id,jid,1,'available','USD',-total_cash),
                (locked.tenant_id,locked.account_id,jid,2,'reserved','USD',total_cash);
    END IF;
    UPDATE account SET version=version+1,next_event=next_event+1
        WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id RETURNING next_event-1 INTO seq;
    INSERT INTO outbox VALUES(locked.tenant_id,locked.account_id,seq,event,'b07.risk.recorded',1,
        transaction_timestamp(),jsonb_build_object('riskDecisionId',rid,'dispatchable',false));
    INSERT INTO audit VALUES(locked.tenant_id,locked.account_id,gen_random_uuid(),member_key()::text,
        'b07.risk.recorded',event,transaction_timestamp(),'non-dispatchable risk decision');
    RETURN p_result || jsonb_build_object('riskDecisionId',rid);
END $$;

CREATE OR REPLACE FUNCTION b07_ledger() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account:=b08_lock(); cash numeric; staged jsonb;
BEGIN
 SELECT coalesce(sum(delta),0) INTO cash FROM posting WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND book='available' AND ccy='USD';
 WITH active AS (
   SELECT bh.bot_id,bh.signed_lots,bh.loss_usd FROM b07_hold bh
   WHERE bh.tenant_id=locked.tenant_id AND bh.account_id=locked.account_id
   AND NOT EXISTS(SELECT FROM intent i WHERE (i.tenant_id,i.account_id,i.risk_id)=(bh.tenant_id,bh.account_id,bh.risk_id))
   AND NOT EXISTS(SELECT FROM b08b_recovered r WHERE (r.tenant_id,r.account_id,r.risk_id,r.bot_id)=(bh.tenant_id,bh.account_id,bh.risk_id,bh.bot_id))
   UNION ALL
   SELECT cp.bot_id,CASE WHEN i.side=1 THEN i.lots-coalesce(f.n,0) ELSE -r.remaining::bigint END,
     CASE WHEN i.side=1 THEN ceil(bh.loss_usd*(i.lots-coalesce(f.n,0))/i.lots*100)/100 ELSE 0 END
   FROM reservation r JOIN intent i USING(tenant_id,account_id,intent_id)
   JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
   JOIN b07_hold bh ON (bh.tenant_id,bh.account_id,bh.risk_id,bh.bot_id)=(i.tenant_id,i.account_id,i.risk_id,cp.bot_id)
   LEFT JOIN (SELECT tenant_id,account_id,order_id,sum(lots) n FROM fill GROUP BY 1,2,3) f
     ON (f.tenant_id,f.account_id,f.order_id)=(i.tenant_id,i.account_id,i.intent_id)
   WHERE r.tenant_id=locked.tenant_id AND r.account_id=locked.account_id AND NOT EXISTS(SELECT FROM b08b_terminal t WHERE (t.tenant_id,t.account_id,t.order_id)=(i.tenant_id,i.account_id,i.intent_id))
 AND EXISTS(SELECT FROM venue_order o WHERE (o.tenant_id,o.account_id,o.order_id)=(i.tenant_id,i.account_id,i.intent_id) AND o.state NOT IN ('expired','canceled','rejected'))
 )
 SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t."botId"),'[]') INTO staged FROM
 (SELECT bot_id AS "botId",coalesce(sum(signed_lots) FILTER(WHERE signed_lots>0),0)::text AS "increaseLots",
 coalesce(-sum(signed_lots) FILTER(WHERE signed_lots<0),0)::text AS "exitLots",trim_scale(sum(loss_usd))::text AS "lossUSD"
 FROM active GROUP BY bot_id) t;
 RETURN jsonb_build_object('version',locked.version::text,'memberId',member_key()::text,'cashUSD',trim_scale(cash)::text,
 'entryLatched',EXISTS(SELECT FROM b08_work WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND (lane='reconcile' OR discrepancy))
 OR EXISTS(SELECT FROM b07_decision WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND result->>'latch' IN ('DAILY_LOSS_LIMIT','DRAWDOWN_LIMIT')),
 'staged',staged);
END $$;

-- Recovered legacy stages can never be promoted, including a current profile.
ALTER FUNCTION b08_bind(uuid,bigint) RENAME TO b08a_bind;
CREATE FUNCTION b08_bind(rid uuid,cut bigint) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM b08_lock();
 IF EXISTS(SELECT FROM b08b_recovered WHERE tenant_id=tenant_key() AND account_id=account_key() AND risk_id=rid)
 THEN RAISE EXCEPTION 'staged hold already recovered'; END IF;
 IF EXISTS(SELECT FROM b07_decision WHERE tenant_id=tenant_key() AND account_id=account_key() AND risk_id=rid
 AND result#>>'{execution,profile}'='b08.synthetic-sell.1') THEN RETURN b08b_bind_exit(rid,cut); END IF;
 RETURN b08a_bind(rid,cut);
END $$;

DO $$
DECLARE writer text:=current_database()||'_writer'; worker text:=current_database()||'_execution';
 risk text:=current_database()||'_risk'; f regprocedure;
BEGIN
 EXECUTE format('GRANT SELECT ON contract_spec TO %I',writer);
 EXECUTE format('GRANT SELECT,INSERT ON b08b_basis,b08b_receipt,b08b_recovered,b08b_terminal,b08b_quarantine,fill,fill_alloc,fill_fee,fee_alloc,lot_match TO %I',writer);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON open_lot,position TO %I',writer);
 EXECUTE format('GRANT SELECT ON fill,fill_alloc,fill_fee,fee_alloc,venue_order TO %I',worker);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='ta' AND (p.proname LIKE 'b08b_%' OR p.proname IN ('b08_observe','b08_prepare','b08_bind')) LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('REVOKE EXECUTE ON FUNCTION b08a_observe(uuid,jsonb),b08a_prepare(uuid,uuid,bigint,bigint) FROM %I',worker);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION b08a_bind(uuid,bigint) FROM %I',risk);
 EXECUTE format('GRANT EXECUTE ON FUNCTION b08_observe(uuid,jsonb),b08_prepare(uuid,uuid,bigint,bigint),b08b_projection(jsonb,bigint) TO %I',worker);
 EXECUTE format('GRANT EXECUTE ON FUNCTION b08_lock(),b08_bind(uuid,bigint),b08b_recover(uuid,text) TO %I',risk);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;


CREATE OR REPLACE FUNCTION b08_lock() RETURNS account LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account;
BEGIN
 SELECT * INTO a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND mode=(SELECT mode FROM environment) AND provider_id='fixture' AND base_ccy='USD' AND position_mode='netted' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'account unavailable' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;

CREATE OR REPLACE FUNCTION b07_find(p_key text,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b08_lock(); d b07_decision;
BEGIN
    SELECT * INTO d FROM b07_decision WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND request_key=p_key;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF d.request_hash IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'risk idempotency conflict'; END IF;
    RETURN d.result || jsonb_build_object('riskDecisionId',d.risk_id);
END $$;
