-- The account-wide Wix CLI user session (refresh token) is replaced by the owner-created Wix CLI
-- account API key (provider wix, kind cli_api_key, secret {key, accountId}). Remove any stored
-- session row; nothing reads or refreshes it any more.
DELETE FROM tenant_credentials WHERE provider = 'wix' AND kind = 'cli_session';
