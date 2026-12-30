-- Pin relation resolution even if a later role is allowed temporary objects.
ALTER FUNCTION ta.guard_identity() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.stamp_tx() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.check_book() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.check_quantum() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.check_fill() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.allocation_totals() SET search_path=pg_catalog,ta,pg_temp;
ALTER FUNCTION ta.refuse_change() SET search_path=pg_catalog,ta,pg_temp;
