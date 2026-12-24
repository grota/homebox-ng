# ADR-0014: LAN access is a network check on every request, with a marker cookie

**Status:** Accepted (2026-12-24).

## Context

A household wants to open the inventory at home without typing a password. The app has no anonymous
mode: every item records who created it, and preferences belong to a user. A visitor without a
password therefore has to act as some account.

The server usually sits behind a reverse proxy, so the connecting address is the proxy's. The
client's address arrives in `X-Forwarded-For`, and a client can put anything in the part of that
header the proxy did not write. The same proxy may serve the internet as well as the home network.

An ordinary session can last 30 days, wherever the device goes. Trusting the address alone, with no
cookie, would let any website open on a home device send uploads and other writes to the app.

## Decision

We will sign a **LAN visitor** in as one configured account, and check the network again on every
request.

The session cookie of a LAN visitor holds a fixed marker instead of a token. The marker grants
nothing by itself. The server sets it on a query, and a mutation or upload is refused without it, so the cookie's
`SameSite=Lax` protects writes as it does for a password session.

A request counts as local when every address it passed through is in a configured network. If it was
forwarded, the machine that connected must also be a configured proxy. We will not use Fastify's
`trustProxy`: it skips trusted hops, so a forged address placed before the Docker gateway would be
taken as the client.

The account, the networks and the proxies are environment variables with no default ranges. They are
not **instance settings**, because a LAN visitor may be an admin and could then widen the access they
came in through. A restored backup would also bring its own ranges with it.

## Consequences

- A device loses access when it leaves the network, and changing the configuration takes effect for
  everyone at the next restart. There are no LAN sessions to revoke.
- Everyone on the network shares one account, so items created through it do not say who added them.
  If that account is an admin, every device on the network is an admin.
- The check is only as good as the address the proxy reports. A proxy that lets clients set their own
  address defeats it, and the server cannot detect that. Neither can it detect a proxy on the LAN that
  is not configured and forwards without a header, because that looks like any other LAN device.
- An instance published without a proxy is open to DNS rebinding from a website visited at home,
  because the server does not check the `Host` header. A proxy that routes by hostname prevents it.
- A new kind of route has to use the shared `authenticate` function. Reading the cookie directly would
  not recognise LAN visitors.

## Related

- [LAN access without a password](../../README.md#lan-access-without-a-password): how to configure it.
