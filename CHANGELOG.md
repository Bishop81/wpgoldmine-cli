# Changelog

## 0.2.0

Security fixes. This is a minor version because two setups that used to work need a change.

### The account key goes only to wpgoldmine.io

`--base` sent `WPGOLDMINE_API_KEY` to whatever host it was given, so a script that built its options from
outside text could be made to give the key away. The key now goes only to `https://wpgoldmine.io`.

**If you use the key with another host**, name that host in `WPGOLDMINE_KEY_HOSTS`. Without it the request
is still made, without the key and with a warning. The key is never sent over plain `http`, except to
your own machine.

### GitHub Action: inputs can no longer run as commands

`args`, `json` and `output-file` were pasted into a shell script, so a workflow that built them from
outside text could be made to run commands. They are now passed as plain text. Quotes in `args` still
keep words together.

**If your `args` used shell features** such as `$VARIABLES`, use a workflow expression instead, for
example `${{ env.NICHE }}`.

The Action also runs a fixed version of the CLI, from an empty folder. Before, it ran the newest version from
the checked-out code, where a pull request could plant a package with the same name and have it run
instead. `output-file` is still relative to the working folder of the step.

This reaches `@v1` users once the `v1` tag moves to this release.
