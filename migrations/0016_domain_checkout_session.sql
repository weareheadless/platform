-- The Stripe Checkout session that started a domain purchase. Checkout keeps what it collected
-- (the owner's name, phone and billing address) on the session, not always on the customer, so
-- the registrant is read back from the session when the customer does not carry those fields
-- yet (lib/domain-purchase.ts). Recorded when Checkout starts, so the webhook finds it too.
-- 0015 is already applied in production; this is additive.
ALTER TABLE site_domains_bought ADD COLUMN checkout_session_id TEXT;
