-- The business's designated human marketing owner: an explicit, revocable grant to one person of
-- the business's Clerk organisation. Holding the organisation's admin role is not the grant, and
-- neither is an assessment. A grant names the organisation it was made in, so a business moved to
-- another organisation carries no authority over. Revocation keeps the row as the record of who
-- held authority and when; at most one unrevoked grant per business.
CREATE TABLE marketing_owner_designations (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  designated_by TEXT NOT NULL,
  designated_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT,
  -- The grant that replaced this one, set in the same write: a replacement inserts only when it
  -- revoked exactly the grant its designator saw, never one someone else revoked meanwhile.
  replaced_by TEXT,
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);

CREATE UNIQUE INDEX marketing_owner_current ON marketing_owner_designations(customer_id) WHERE revoked_at IS NULL;
