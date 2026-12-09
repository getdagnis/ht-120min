BEGIN;

-- Keep a click from claiming more than one payment when no BMC return arrives.
ALTER TABLE public.next_season_bmc_payments
  ADD COLUMN claimed_click_id uuid UNIQUE REFERENCES public.fundraiser_clicks(id);

CREATE OR REPLACE FUNCTION public.match_next_season_bmc_returns(p_item_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE candidate record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(p_item_id);

  -- Existing return-based attribution always runs before the click fallback.
  FOR candidate IN
    SELECT payment.payment_id, pending.id AS return_id,
      pending.manager_id, pending.manager_name, pending.click_id
    FROM public.next_season_bmc_payments AS payment
    JOIN public.next_season_bmc_items AS item ON item.payment_id = payment.payment_id
    JOIN public.next_season_bmc_returns AS pending ON pending.item_id = item.item_id
    WHERE item.item_id = p_item_id AND NOT payment.refunded
      AND payment.claimed_manager_id IS NULL AND pending.claimed_payment_id IS NULL
      AND payment.bmc_created_at BETWEEN pending.returned_at - interval '20 minutes'
        AND pending.returned_at + interval '1 minute'
    ORDER BY (pending.click_id IS NOT NULL) DESC,
      (abs(extract(epoch FROM pending.returned_at - payment.bmc_created_at)) <= 120) DESC,
      abs(extract(epoch FROM pending.returned_at - payment.bmc_created_at)), pending.id
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.next_season_bmc_returns
      WHERE id = candidate.return_id AND claimed_payment_id IS NULL) THEN CONTINUE; END IF;
    UPDATE public.next_season_bmc_payments
      SET claimed_manager_id = candidate.manager_id,
        claimed_at = now(), public_name = candidate.manager_name, updated_at = now()
      WHERE payment_id = candidate.payment_id AND claimed_manager_id IS NULL AND NOT refunded;
    IF FOUND THEN
      UPDATE public.next_season_bmc_returns
        SET claimed_payment_id = candidate.payment_id,
          match_method = CASE WHEN candidate.click_id IS NULL THEN 'timing' ELSE 'click' END
        WHERE id = candidate.return_id AND claimed_payment_id IS NULL;
    END IF;
  END LOOP;

  FOR candidate IN
    SELECT payment.payment_id, click.id AS click_id, click.manager_id,
      trim(profile.manager_name) AS manager_name
    FROM public.next_season_bmc_payments AS payment
    JOIN public.next_season_bmc_items AS item ON item.payment_id = payment.payment_id
    JOIN public.fundraiser_clicks AS click ON click.item_id = item.item_id
      AND click.manager_id IS NOT NULL
      AND click.clicked_at BETWEEN payment.bmc_created_at - interval '1 hour'
        AND payment.bmc_created_at
    JOIN public.profiles AS profile ON profile.hattrick_user_id = click.manager_id
    WHERE item.item_id = p_item_id AND NOT payment.refunded
      AND payment.claimed_manager_id IS NULL
      AND length(trim(profile.manager_name)) BETWEEN 1 AND 60
      AND NOT EXISTS (SELECT 1 FROM public.next_season_bmc_payments AS used
        WHERE used.claimed_click_id = click.id)
      AND NOT EXISTS (SELECT 1 FROM public.next_season_bmc_returns AS used
        WHERE used.click_id = click.id AND used.claimed_payment_id IS NOT NULL)
    ORDER BY payment.bmc_created_at - click.clicked_at, payment.payment_id, click.id
  LOOP
    UPDATE public.next_season_bmc_payments AS payment
      SET claimed_manager_id = candidate.manager_id,
        claimed_click_id = candidate.click_id,
        claimed_at = now(), public_name = candidate.manager_name, updated_at = now()
      WHERE payment.payment_id = candidate.payment_id
        AND payment.claimed_manager_id IS NULL AND NOT payment.refunded
        AND NOT EXISTS (SELECT 1 FROM public.next_season_bmc_payments AS used
          WHERE used.claimed_click_id = candidate.click_id)
        AND NOT EXISTS (SELECT 1 FROM public.next_season_bmc_returns AS used
          WHERE used.click_id = candidate.click_id AND used.claimed_payment_id IS NOT NULL);
  END LOOP;
END;
$$;

-- A return that arrives after its webhook must still recognize the same manager.
CREATE OR REPLACE FUNCTION public.claim_fundraiser_return(
  p_return_key uuid, p_item_id bigint, p_manager_id bigint, p_manager_name text,
  p_returned_at timestamptz, p_click_id uuid
) RETURNS TABLE(matched boolean, method text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_return_id bigint;
  v_click_id uuid;
  v_payment_id bigint;
BEGIN
  IF p_return_key IS NULL OR p_item_id NOT IN (599984, 599987, 599986, 599982)
    OR p_manager_id IS NULL OR p_manager_id <= 0
    OR p_manager_name IS NULL OR length(trim(p_manager_name)) NOT BETWEEN 1 AND 60
    OR p_returned_at IS NULL OR p_returned_at > now() + interval '1 minute'
    OR p_returned_at < now() - interval '7 days' THEN
    RAISE EXCEPTION 'Invalid fundraiser return';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(p_item_id);
  SELECT id INTO v_click_id FROM public.fundraiser_clicks
    WHERE item_id = p_item_id AND manager_id = p_manager_id
      AND clicked_at <= p_returned_at AND clicked_at >= p_returned_at - interval '1 day'
    ORDER BY (id = p_click_id) DESC, clicked_at DESC LIMIT 1;
  SELECT id INTO v_return_id FROM public.next_season_bmc_returns
    WHERE return_key = p_return_key AND manager_id = p_manager_id AND item_id = p_item_id;
  IF v_return_id IS NULL THEN
    INSERT INTO public.next_season_bmc_returns
      (return_key, item_id, manager_id, manager_name, returned_at, click_id)
    VALUES (p_return_key, p_item_id, p_manager_id, trim(p_manager_name), p_returned_at, v_click_id)
    ON CONFLICT (return_key) DO NOTHING RETURNING id INTO v_return_id;
  END IF;
  IF v_return_id IS NULL THEN RETURN QUERY SELECT false, NULL::text; RETURN; END IF;

  -- Reuse a payment already recognized from this manager's click before matching another one.
  IF EXISTS (SELECT 1 FROM public.next_season_bmc_returns
    WHERE id = v_return_id AND claimed_payment_id IS NULL) THEN
    SELECT payment.payment_id INTO v_payment_id
    FROM public.next_season_bmc_payments AS payment
    JOIN public.next_season_bmc_items AS item ON item.payment_id = payment.payment_id
    WHERE item.item_id = p_item_id AND NOT payment.refunded
      AND payment.claimed_manager_id = p_manager_id AND payment.claimed_click_id IS NOT NULL
      AND payment.bmc_created_at BETWEEN p_returned_at - interval '20 minutes'
        AND p_returned_at + interval '1 minute'
      AND NOT EXISTS (SELECT 1 FROM public.next_season_bmc_returns AS used
        WHERE used.claimed_payment_id = payment.payment_id)
    ORDER BY (payment.claimed_click_id = v_click_id) DESC,
      abs(extract(epoch FROM p_returned_at - payment.bmc_created_at)), payment.payment_id
    LIMIT 1;
    IF v_payment_id IS NOT NULL THEN
      UPDATE public.next_season_bmc_returns
        SET claimed_payment_id = v_payment_id, match_method = 'click'
        WHERE id = v_return_id AND claimed_payment_id IS NULL;
    END IF;
  END IF;
  PERFORM public.match_next_season_bmc_returns(p_item_id);

  RETURN QUERY SELECT payment.payment_id IS NOT NULL, pending.match_method
    FROM public.next_season_bmc_returns AS pending
    LEFT JOIN public.next_season_bmc_payments AS payment
      ON payment.payment_id = pending.claimed_payment_id AND NOT payment.refunded
    WHERE pending.id = v_return_id;
END;
$$;

REVOKE ALL ON FUNCTION public.match_next_season_bmc_returns(bigint),
  public.claim_fundraiser_return(uuid,bigint,bigint,text,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_next_season_bmc_returns(bigint),
  public.claim_fundraiser_return(uuid,bigint,bigint,text,timestamptz,uuid)
  TO service_role;

COMMIT;


-- applied!