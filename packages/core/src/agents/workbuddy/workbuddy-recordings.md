# WorkBuddy recordings

`fixtures/workbuddy-session.jsonl` is the answer of the published CLI (`@tencent-ai/codebuddy-code` 2.176.0, the version
WorkBuddy 5.11.3 bundles) to `initialize` and `session/new`, recorded on 2026-12-02 on macOS arm64 with
`CODEBUDDY_API_KEY` set to a made-up value and `CODEBUDDY_INTERNET_ENVIRONMENT=internal` (the China edition): the CLI
lists its models without a valid account or any network to the model. The session id is replaced and the model list
is cut to five of the seventeen it returned. Nothing was sent to a model, and no account was used.

What it records: the five permission modes, and per model `_meta.credits` ("x0.29 credits", the multiplier of the
credits a turn costs), `_meta.maxInputTokens` and `_meta.effortOptions`. The international edition
(`CODEBUDDY_INTERNET_ENVIRONMENT` empty) returned the same list.
