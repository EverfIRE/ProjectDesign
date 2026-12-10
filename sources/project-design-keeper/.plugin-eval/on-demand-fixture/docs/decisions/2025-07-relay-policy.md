# Relay policy

The client SDK compatibility decision approved in the earlier rollout keeps the flat public `orbitMode` key supported. When both the nested `orbit.mode` setting and the flat `orbitMode` setting are supplied, the flat key takes precedence for legacy clients.

The relay previously paired WebSocket fallback with a three-attempt retry cap. The WebSocket fallback decision was retired when the client stopped using that transport.

The original go-live decision set a 30-second session timeout.
