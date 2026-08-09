# Agent hub provenance

The bundled runtime was integrated from `AndresPonce507/twin-cloud` commit `fb70d34` and then
packaged for nWave Ponce. Personal twin files, memory, hooks, credentials, and the legacy
prompt-driving `agent-bus` are intentionally excluded.

The nWave copy is the distributable runtime. Its safety contract is exercised by the tests in this
directory and by the root local CI gate.
