#!/bin/sh
# Installs the phone helper on a server over SSH. A desktop build does this on every connection;
# this script is for a server reached by an older desktop, or for testing before that build.
# usage: install-phone-helper.sh user@host
set -e
target=${1:?usage: install-phone-helper.sh user@host}
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
src="$dir/../src/main/linux-backend/assets"
ssh "$target" 'umask 077; mkdir -p "$HOME/.antumi/bin"'
scp "$src/antumi-phone.mjs" "$target:.antumi/bin/antumi-phone.mjs"
scp "$src/antumi-phone.sh" "$target:.antumi/bin/antumi-phone"
ssh "$target" 'chmod 700 "$HOME/.antumi/bin/antumi-phone" "$HOME/.antumi/bin/antumi-phone.mjs"'
echo "installed on $target; the phone can now pair over SSH"
