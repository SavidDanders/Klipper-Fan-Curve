#!/bin/bash
# Install or remove the fan curve module and its editor page.
# Run this on the printer's host (e.g. the Pi), without sudo:
#   bash install.sh        install
#   bash install.sh -u     uninstall
#
# It links Klipper, Mainsail and Fluidd to this folder, so updating the folder
# updates everything. In your config folder it adds fan_curve.cfg, if that isn't
# there yet, a link in Mainsail's sidebar (.theme/navi.json), and updates from
# Mainsail or Fluidd in moonraker.conf. It never changes printer.cfg.
set -e

SRC="$(cd "$(dirname "$0")" && pwd)"
KLIPPER="$HOME/klipper"
CONFIGS=("$HOME"/printer_data/config "$HOME"/printer_*_data/config
    "$HOME"/klipper_config)
UNINSTALL=""

usage() {
    echo "Usage: bash install.sh [-k <klipper folder>] [-c <config folder>] [-u]"
    echo "  -u  uninstall"
    exit 1
}
while getopts "k:c:u" ARG; do
    case $ARG in
        k) KLIPPER="$OPTARG";;
        c) CONFIGS=("$OPTARG");;
        u) UNINSTALL=1;;
        *) usage;;
    esac
done

# Older setups have two names for the same config folder
DIRS=()
for CONFIG in "${CONFIGS[@]}"; do
    [ -d "$CONFIG" ] || continue
    CONFIG="$(cd "$CONFIG" && pwd -P)"
    printf '%s\n' "${DIRS[@]}" | grep -qxF "$CONFIG" || DIRS+=("$CONFIG")
done
CONFIGS=("${DIRS[@]}")

if [ "$EUID" = 0 ]; then
    echo "Run this as your normal user, without sudo."
    exit 1
fi
EXTRAS="$KLIPPER/klippy/extras"
MODULE="$EXTRAS/fan_curve.py"
if [ ! -f "$EXTRAS/fan.py" ]; then
    echo "Klipper was not found in $KLIPPER"
    echo "Give its location like this: bash install.sh -k /path/to/klipper"
    exit 1
fi

# Put a link to $1 at $2, in place of the copy that earlier versions made
link() {
    if [ -d "$2" ] && [ ! -L "$2" ] && [ -f "$2/fanicon.js" ]; then
        rm -r "$2"
    fi
    ln -sfn "$1" "$2"
}

# Add the editor to Mainsail's sidebar ("add") or take it out ("remove"),
# leaving any other links there alone
sidebar() {
    python3 - "$1" "$2/.theme/navi.json" << 'EOF' || true
import json, os, sys
action, path = sys.argv[1:]
links = []
try:
    if os.path.exists(path):
        with open(path) as f:
            links = json.load(f)
    others = [link for link in links if link.get('href') != '/fan_curve/']
except (ValueError, AttributeError):
    print("Could not read %s, so the sidebar link was not changed." % (path,))
    sys.exit()
found = len(others) < len(links)
if found == (action == 'add'):
    sys.exit()
if action == 'add':
    links.append({
        'title': 'Fan curves', 'href': '/fan_curve/', 'target': 'embed',
        'position': 85,
        'icon': 'M3 3h2v16h16v2H3zM7 14l4-5 4 2 4.4-6.2 1.6 1.2-5.3 7.5'
                '-4.1-2-3 3.7z'})
    os.makedirs(os.path.dirname(path), exist_ok=True)
else:
    links = others
if links:
    with open(path, 'w') as f:
        json.dump(links, f, indent=2)
else:
    os.remove(path)
print("%s the sidebar link in %s"
      % ("Added" if action == 'add' else "Removed", path))
EOF
}

# Set up updates in moonraker.conf ("add") or undo that ("remove"), then restart
# Moonraker if anything changed. Everything else in the file stays as it is.
moonraker() {
    [ -f "$2/moonraker.conf" ] || return 0
    python3 - "$1" "$2/moonraker.conf" "${SRC/#$HOME/\~}" "$ORIGIN" << 'EOF' || true
import re, sys, urllib.request
action, path, folder, origin = sys.argv[1:]
OURS = 'update_manager fan_curve'
try:
    with open(path, encoding='utf-8', newline='') as f:
        text = f.read()
except (OSError, ValueError) as e:
    sys.exit(print("Could not read %s: %s" % (path, e)))
eol = '\r\n' if '\r\n' in text else '\n'
lines = text.split(eol)

def section(name):
    # The line numbers of a section's header and of the end of its options
    for start, line in enumerate(lines):
        if re.match(r'\[\s*%s\s*\]' % (re.escape(name),), line):
            end = start + 1
            while end < len(lines) and not lines[end].startswith('['):
                end += 1
            return start, end
    return None

# Updating Mainsail or Fluidd deletes its folder, except for persistent_files
for site in ('mainsail', 'fluidd'):
    found = section('update_manager ' + site)
    if not found:
        continue
    start, end = found
    option = [i for i in range(start + 1, end)
              if re.match(r'persistent_files\s*[:=]', lines[i])]
    kept = [i for i in range(start + 1, end) if re.match(
        r'(persistent_files\s*[:=]|\s)\s*fan_curve\s*$', lines[i])]
    if action == 'add' and not kept:
        if option:
            lines.insert(option[0] + 1, '    fan_curve')
        else:
            lines.insert(start + 1, 'persistent_files: fan_curve')
    elif action == 'remove' and kept:
        i = kept[0]
        more = i + 1 < end and re.match(r'\s+[^\s#;]', lines[i + 1])
        if i in option and more:
            lines[i] = 'persistent_files:'
        else:
            del lines[i]
            # Don't leave the option behind without a value
            if option and i == option[0] + 1 and re.match(
                    r'persistent_files\s*[:=]\s*$', lines[option[0]]) \
                    and not (i < end - 1 and re.match(r'\s+[^\s#;]', lines[i])):
                del lines[option[0]]

found = section(OURS)
if action == 'add' and not found and origin:
    if not lines[-1]:
        lines.pop()
    # "stable" offers only numbered releases, not every change on GitHub
    lines += ['', '[%s]' % (OURS,), 'type: git_repo', 'channel: stable',
              'path: ' + folder,
              'origin: ' + origin, 'primary_branch: main',
              'managed_services: klipper', '']
elif action == 'remove' and found:
    start, end = found
    stop = start + 1
    while stop < end and re.match(r'[\w\s]*\w\s*[:=]', lines[stop]):
        stop += 1
    if start and not lines[start - 1].strip():
        start -= 1
    del lines[start:stop]

new = eol.join(lines)
if new == text:
    sys.exit()
try:
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(new)
except OSError as e:
    sys.exit(print("Could not change %s: %s" % (path, e)))
print("%s updates in %s" % ("Set up" if action == 'add' else "Removed", path))
port = re.search(r'^port\s*[:=]\s*(\d+)', new, re.M)
try:
    urllib.request.urlopen(urllib.request.Request(
        'http://127.0.0.1:%s/server/restart' % (port.group(1) if port else 7125,),
        method='POST'), timeout=10).close()
    print("Restarted Moonraker.")
except OSError:
    print("Restart Moonraker from the power menu in Mainsail or Fluidd.")
EOF
}

uninstall() {
    # Klipper can't start with [fan_curve] sections once the module is gone
    for CONFIG in "${CONFIGS[@]}"; do
        for FILE in "$CONFIG"/*.cfg; do
            case "$(basename "$FILE")" in
                printer-[0-9]*) continue;; # Klipper's backups
                fan_curve.cfg)
                    # Only matters if another file includes it
                    grep -qE '^\[include (\./)?(fan_curve|\*)\.cfg\]' \
                        "$CONFIG"/[!f]*.cfg "$CONFIG"/f[!a]*.cfg \
                        2>/dev/null || continue;;
            esac
            if grep -qE '^\[fan_curve[] ]' "$FILE" 2>/dev/null; then
                echo "Klipper still uses the fan curves in"
                echo "  $FILE"
                echo "and can't start without the module. First delete the line"
                echo "[include fan_curve.cfg] from printer.cfg, and any [fan_curve] sections"
                echo "in other files. Then run this again. Nothing was removed."
                exit 1
            fi
        done
    done
    rm -f "$MODULE"
    if [ -f "$EXCLUDE" ]; then
        sed -i '\#^klippy/extras/fan_curve\.py$#d' "$EXCLUDE"
    fi
    for WEB in "$HOME/mainsail" "$HOME/fluidd"; do
        rm -rf "$WEB/fan_curve"
    done
    for CONFIG in "${CONFIGS[@]}"; do
        [ -d "$CONFIG" ] || continue
        sidebar remove "$CONFIG"
        moonraker remove "$CONFIG"
    done
    echo "Removed the Klipper module and the editor."
    echo
    echo "To finish:"
    echo "- Delete this folder:  rm -rf $SRC"
    echo "- Restart Klipper from the power menu in Mainsail or Fluidd."
    echo "fan_curve.cfg was left alone. If you delete it, also delete the line"
    echo "[include fan_curve.cfg] from printer.cfg."
}

EXCLUDE="$KLIPPER/.git/info/exclude"
# Only a folder made with "git clone" can be updated from Mainsail or Fluidd
ORIGIN=""
if [ -d "$SRC/.git" ]; then
    ORIGIN="$(git -C "$SRC" config remote.origin.url || true)"
fi
if [ -n "$UNINSTALL" ]; then
    uninstall
    exit 0
fi

UPDATED=""
if [ -f "$MODULE" ] && ! cmp -s "$SRC/fan_curve.py" "$MODULE"; then
    UPDATED=1
fi
link "$SRC/fan_curve.py" "$MODULE"
echo "Installed the Klipper module."

# Stop git (and so Moonraker's update page) from listing the added file
if [ -d "$KLIPPER/.git/info" ] \
    && ! grep -qxF "klippy/extras/fan_curve.py" "$EXCLUDE" 2>/dev/null; then
    echo "klippy/extras/fan_curve.py" >> "$EXCLUDE"
fi

# The editor is served next to Mainsail or Fluidd, at /fan_curve/
FOUND=""
for WEB in "$HOME/mainsail" "$HOME/fluidd"; do
    [ -f "$WEB/index.html" ] || continue
    link "$SRC/gui" "$WEB/fan_curve"
    echo "Installed the editor in $WEB/fan_curve"
    FOUND=1
done
if [ -z "$FOUND" ]; then
    echo "Mainsail and Fluidd were not found, so the editor was not installed."
fi

# Go through the config folder of each printer on this host
for CONFIG in "${CONFIGS[@]}"; do
    [ -d "$CONFIG" ] || continue
    # The file for fan curves, which is never overwritten
    if [ ! -e "$CONFIG/fan_curve.cfg" ]; then
        cp "$SRC/fan_curve.cfg" "$CONFIG/fan_curve.cfg"
        echo "Added $CONFIG/fan_curve.cfg"
    else
        echo "Kept $CONFIG/fan_curve.cfg as it is"
    fi
    if [ -f "$HOME/mainsail/index.html" ]; then
        sidebar add "$CONFIG"
    fi
    moonraker add "$CONFIG"
done

echo
if [ -n "$UPDATED" ]; then
    echo "To finish the update when the printer is not printing, restart the Klipper"
    echo "service from the power menu in Mainsail or Fluidd."
    echo
fi
echo "If you haven't yet, add this line near the top of printer.cfg:"
echo "  [include fan_curve.cfg]"
if [ -n "$FOUND" ]; then
    echo "Then reload Mainsail and click Fan curves in the sidebar, or open"
    echo "http://<your printer>/fan_curve/"
fi
