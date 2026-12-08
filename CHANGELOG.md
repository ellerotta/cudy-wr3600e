# Changelog

Each release gets a `## vX.Y.Z` section; the release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here
fails the build on purpose.

## Unreleased

## v0.1.0

First public build. Same base as the image that has been running on our
WR3600E since 2026-12-08: the port's v2026-11-24-pre release with the R82
device tree, WAN on switch port 3, and the trial boot fix.

New compared to that image:

- wifi66 takes the LAN address from `wifi66.settings.lan`, serves static
  leases and follows podkop's DNS settings; `/etc/init.d/dnsmasq` hands
  restarts to it.
- netspread spreads the network work over the four cores. On our unit that
  took 5 GHz from 60-70 to 160-180 Mbit/s.
- The dead `podkop sota_*` crontab lines are gone.
