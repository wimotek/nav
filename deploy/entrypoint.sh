#!/bin/sh
set -eu
# Settings written by the setup wizard override nothing explicitly provided
# by the container environment (see config.ApplyFile).
if [ -f /data/nav.env ]; then
  . /data/nav.env
fi
exec /usr/local/bin/nav "$@"
