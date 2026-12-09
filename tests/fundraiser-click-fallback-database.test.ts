import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Explicit opt-in; this test destroys the public schema of a disposable local cluster.
const socket = process.env.HT120_FUNDRAISER_TEST_POSTGRES_SOCKET;
const enabled = Boolean(socket?.startsWith('/private/tmp/ht120-fundraiser-pg.') ||
  socket?.startsWith('/tmp/ht120-fundraiser-pg.'));
const args = ['-h', socket || '', '-p', '55444', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-q'];
const sql = (input: string) => execFileSync('psql', args, { input, encoding: 'utf8' }).trim();
const clickId = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const item = (id = 599987) => `'[{"item_id":${id},"quantity":1,"euro_cents":500}]'::jsonb`;
const record = (paymentId: number, createdAt: string, refunded = false, product = 599987) =>
  `SELECT public.record_next_season_bmc_order(${paymentId},${refunded},${createdAt},now(),${item(product)});`;
const reset = () => sql(`TRUNCATE public.next_season_bmc_returns, public.next_season_bmc_items,
  public.next_season_bmc_payments, public.fundraiser_clicks, public.profiles CASCADE;`);

test('verified Shop orders prefer returns, then match the closest authenticated click once', { skip: !enabled }, () => {
  sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  sql('CREATE TABLE public.profiles (hattrick_user_id bigint PRIMARY KEY, manager_name text NOT NULL);');
  for (const number of [169, 170, 171, 172, 173]) {
    const file = number === 169 ? '169_next_season_campaign.sql'
      : number === 170 ? '170_fundraiser_shop.sql'
        : number === 171 ? '171_fundraiser_recent_supporters_first.sql'
          : number === 172 ? '172_fundraiser_clicks_and_returns.sql'
            : '173_fundraiser_click_fallback.sql';
    sql(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }

  // The confirmed no-return case: click 55 seconds before the Shop purchase.
  sql(`INSERT INTO public.profiles VALUES (42,'FlagManager');
    INSERT INTO public.fundraiser_clicks(id,item_id,manager_id,clicked_at)
      VALUES ('${clickId(1)}',599987,42,now()-interval '120 seconds');`);
  sql(record(990001, "now()-interval '65 seconds'"));
  assert.equal(sql('SELECT claimed_manager_id||\':\'||public_name FROM public.next_season_bmc_payments WHERE payment_id=990001;'), '42:FlagManager');
  assert.equal(sql('SELECT claimed_click_id FROM public.next_season_bmc_payments WHERE payment_id=990001;'), clickId(1));
  assert.equal(sql('SELECT count(*) FROM public.next_season_bmc_returns;'), '0');
  assert.equal(sql('SELECT quantity FROM public.next_season_fundraiser_summary() WHERE item_id=599987;'), '1');
  sql(record(990001, "now()-interval '65 seconds'"));
  assert.equal(sql('SELECT count(*) FROM public.next_season_bmc_items WHERE payment_id=990001;'), '1');

  // A later thank-you return recognizes that payment, not another pending payment.
  sql(`INSERT INTO public.next_season_bmc_payments(payment_id,refunded,bmc_created_at)
    VALUES (990008,false,now()-interval '40 seconds');
    INSERT INTO public.next_season_bmc_items(payment_id,item_id,quantity,euro_cents)
    VALUES (990008,599987,1,500);`);
  assert.equal(sql(`SELECT matched||':'||method FROM public.claim_fundraiser_return(
    '${clickId(101)}',599987,42,'FlagManager',now(),'${clickId(1)}');`), 'true:click');
  assert.equal(sql(`SELECT matched||':'||method FROM public.claim_fundraiser_return(
    '${clickId(101)}',599987,42,'FlagManager',now(),'${clickId(1)}');`), 'true:click');
  assert.equal(sql('SELECT claimed_payment_id FROM public.next_season_bmc_returns;'), '990001');
  assert.equal(sql('SELECT count(*) FROM public.next_season_bmc_returns;'), '1');
  assert.equal(sql('SELECT claimed_manager_id IS NULL FROM public.next_season_bmc_payments WHERE payment_id=990008;'), 't');

  reset();
  sql(`INSERT INTO public.profiles VALUES (42,'ClickManager'),(43,'ReturnManager');
    INSERT INTO public.fundraiser_clicks(id,item_id,manager_id,clicked_at)
      VALUES ('${clickId(2)}',599987,42,now()-interval '2 minutes');
    INSERT INTO public.next_season_bmc_returns(item_id,manager_id,manager_name,returned_at)
      VALUES (599987,43,'ReturnManager',now()-interval '30 seconds');`);
  sql(record(990002, "now()-interval '1 minute'"));
  assert.equal(sql('SELECT claimed_manager_id||\':\'||public_name FROM public.next_season_bmc_payments WHERE payment_id=990002;'), '43:ReturnManager');
  assert.equal(sql('SELECT claimed_click_id IS NULL FROM public.next_season_bmc_payments WHERE payment_id=990002;'), 't');

  reset();
  sql(`INSERT INTO public.profiles VALUES (42,'EarlierClick'),(43,'CloserClick');
    INSERT INTO public.fundraiser_clicks(id,item_id,manager_id,clicked_at) VALUES
      ('${clickId(3)}',599987,42,now()-interval '10 minutes'),
      ('${clickId(4)}',599987,43,now()-interval '2 minutes');`);
  sql(record(990003, "now()-interval '1 minute'"));
  assert.equal(sql('SELECT claimed_manager_id FROM public.next_season_bmc_payments WHERE payment_id=990003;'), '43');

  reset();
  sql(`INSERT INTO public.profiles VALUES (42,'OneClick');
    INSERT INTO public.fundraiser_clicks(id,item_id,manager_id,clicked_at)
      VALUES ('${clickId(5)}',599987,42,now()-interval '2 minutes');
    INSERT INTO public.next_season_bmc_payments(payment_id,refunded,bmc_created_at) VALUES
      (990004,false,now()-interval '1 minute'),(990005,false,now()-interval '30 seconds');
    INSERT INTO public.next_season_bmc_items(payment_id,item_id,quantity,euro_cents) VALUES
      (990004,599987,1,500),(990005,599987,1,500);
    SELECT public.match_next_season_bmc_returns(599987);`);
  assert.equal(sql('SELECT payment_id FROM public.next_season_bmc_payments WHERE claimed_manager_id=42;'), '990004');
  assert.equal(sql('SELECT claimed_manager_id IS NULL FROM public.next_season_bmc_payments WHERE payment_id=990005;'), 't');
  sql(record(990004, "now()-interval '1 minute'", true));
  assert.equal(sql('SELECT refunded::text||\':\'||(public_name IS NULL)::text FROM public.next_season_bmc_payments WHERE payment_id=990004;'), 'true:true');
  assert.equal(sql('SELECT quantity FROM public.next_season_fundraiser_summary() WHERE item_id=599987;'), '1');

  reset();
  sql(`INSERT INTO public.profiles VALUES (42,'WrongProduct'),(43,'OldClick'),(44,'LaterClick');
    INSERT INTO public.fundraiser_clicks(id,item_id,manager_id,clicked_at) VALUES
      ('${clickId(6)}',599984,42,now()-interval '2 minutes'),
      ('${clickId(7)}',599987,43,now()-interval '2 hours'),
      ('${clickId(8)}',599987,44,now()+interval '1 minute'),
      ('${clickId(9)}',599987,NULL,now()-interval '2 minutes'),
      ('${clickId(10)}',599987,45,now()-interval '2 minutes');`);
  sql(record(990006, 'now()'));
  assert.equal(sql('SELECT claimed_manager_id IS NULL FROM public.next_season_bmc_payments WHERE payment_id=990006;'), 't');
  assert.equal(sql('SELECT quantity FROM public.next_season_fundraiser_summary() WHERE item_id=599987;'), '1');
  sql(record(990007, 'now()', true));
  sql(record(990007, 'now()'));
  assert.equal(sql('SELECT refunded::text||\':\'||(claimed_manager_id IS NULL)::text FROM public.next_season_bmc_payments WHERE payment_id=990007;'), 'true:true');
  assert.equal(sql('SELECT quantity FROM public.next_season_fundraiser_summary() WHERE item_id=599987;'), '1');
  assert.equal(sql(`SELECT has_function_privilege('anon',
    'public.match_next_season_bmc_returns(bigint)', 'EXECUTE');`), 'f');
});
