-- Provider API keys may be stored encrypted under the deployment master key.
-- Empty string means the key comes from the MODEL_* environment variable named by secret_ref.
ALTER TABLE model_providers
  ADD COLUMN api_key_ciphertext text NOT NULL DEFAULT '';
