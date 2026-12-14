# Runs only inside the test container on its own X11 display.
set -euo pipefail
export XDG_RUNTIME_DIR="$(mktemp -d)"
cp -r /fixture /tmp/app
# Reserve desktop space so maximizing and entering full screen have different sizes.
cat > /tmp/wm.xml <<'XML'
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <margins><top>40</top></margins>
  <applications><application class="*"><decor>no</decor></application></applications>
  <keyboard><keybind key="A-F10"><action name="ToggleMaximize"/></keybind></keyboard>
</openbox_config>
XML
openbox --config-file /tmp/wm.xml > /tmp/wm.log 2>&1 &
wm=$!
sleep 0.5
start_window() {
  gpui-shell run /tmp/app --watch >> /tmp/shell.log 2>&1 &
  shell=$!
  window=$(timeout 20 xdotool search --sync --onlyvisible --name . | head -1)
  xdotool windowfocus "$window"
}
trap 'kill "$shell" "$wm" 2>/dev/null || true; cat /tmp/shell.log' EXIT
start_window
wait_for_log() {
  for i in {1..200}; do
    if [[ $(grep -Fc "$1" /tmp/shell.log || true) -ge ${2:-1} ]]; then return; fi
    sleep 0.1
  done
  echo "Timed out waiting for $1" >&2
  exit 1
}
wait_for_size() {
  local actual
  for i in {1..100}; do
    actual=$(xdotool getwindowgeometry --shell "$window" | awk -F= '/^WIDTH=/{w=$2} /^HEIGHT=/{print w, $2}')
    if [[ "$actual" == "$1" ]]; then return; fi
    sleep 0.1
  done
  echo "Expected window size $1, got $actual" >&2
  exit 1
}
read -r width height < <(xdotool getdisplaygeometry)
work_area="$width $((height - 40))"
wait_for_size "$work_area"
xdotool key F11
wait_for_size "$width $height"
xdotool key F11
wait_for_size "$work_area"
xdotool key alt+F10
wait_for_size "880 720"
# Use a real window manager so a missing drag region cannot pass this test.
xdotool windowmove "$window" 35 35
sleep 0.3
position() { xdotool getwindowgeometry --shell "$window" | grep '^X='; }
start=$(position)
xdotool mousemove --window "$window" 550 10 mousedown 1 sleep .1 \
  mousemove_relative 5 1 sleep .15 mousemove_relative 100 50 sleep .18 \
  mousemove_relative 40 20 sleep .15 mouseup 1
if [[ "$(position)" == "$start" ]]; then echo "Title bar drag failed" >&2; exit 1; fi

# No focus delay between the shortcut and typing. Check the entire prefix.
xdotool key c
xdotool type --delay 25 "Immediate"
wait_for_log "First characters received"
# Replace the bundle while typing, in the same window and without clicking to refocus.
reload() {
  printf '\nconsole.log("Loaded revision %s")\n' "$1" >> /tmp/app/main.js
  wait_for_log "Loaded revision $1"
  sleep .35
  wait_for_size "880 720"
}
reload 1
xdotool type --delay 25 " again"
wait_for_log "Typing after reload"
xdotool mousemove --window "$window" 300 350 click 1
xdotool type --delay 25 " after click"
wait_for_log "Typing after click"
wait_for_log "Title refocused"
xdotool key --delay 150 Tab Tab Tab Return
xdotool type --delay 25 " after tab"
wait_for_log "Typing after tab"
wait_for_log "Title refocused" 2
xdotool type --delay 35 " and repeated native changes and Effect UI renders well past the QuickJS compilation threshold."
wait_for_log "Draft received"
xdotool key Escape
wait_for_log "Workspace focused"
# On ARM builders, a second reload in the emulated QuickJS process can hit
# the five-second event limit. Exercise each reload in its own window there.
if [[ "${BUILDARCH:-amd64}" == arm64 ]]; then
  kill "$shell"
  wait "$shell" || true
  start_window
  wait_for_size "$work_area"
  xdotool key alt+F10
  wait_for_size "880 720"
  xdotool windowmove "$window" 135 85
fi
xdotool key --delay 160 shift+slash Escape v j Right
sleep .25
reload 2
xdotool key Return
wait_for_log "Editing Review the welcome flow"
xdotool key Escape
wait_for_log "Editor closed"
xdotool key v
wait_for_log "Layout switched" 2
xdotool mousemove --window "$window" 300 240 click 1
wait_for_log "Editing Collect early feedback"
# Deletion confirmation suspends editing. Escape restores the draft and
# a second Escape returns to board controls.
before_delete=$(grep -Fc "Workspace focused" /tmp/shell.log)
sleep .25
xdotool mousemove --window "$window" 184 405 click 1
wait_for_log "Workspace focused" "$((before_delete + 1))"
wait_for_log "Confirming deletion"
xdotool key Escape
wait_for_log "Editing Collect early feedback" 2
xdotool key --delay 160 Escape Tab Tab Return
wait_for_log "Creating issue" 2
# Remove the focused sidebar button and then the focused filter chip.
xdotool key Escape sleep .35 mousemove --window "$window" 114 341 click 1 sleep .35 \
  key bracketleft sleep .35 key c
wait_for_log "Creating issue" 3
xdotool key Escape sleep .35 mousemove --window "$window" 305 116 click 1 sleep .35 key c
wait_for_log "Creating issue" 4
xdotool key Escape sleep .35 key bracketleft sleep .35

# Cards use window-relative coordinates even after dragging the title bar.
drag_card() {
  xdotool mousemove --window "$window" 300 240 mousedown 1 sleep .15 \
    mousemove --window "$window" 328 250 sleep .15 \
    mousemove --window "$window" "$1" "$2" sleep .2 mouseup 1
}
drag_card 510 230
wait_for_log "Moved ENG-1 to Active [1,3,6,7]"
sleep .4
drag_card 300 580
wait_for_log "Moved ENG-2 to Backlog [5,2]"
sleep .4
# Escape cancels a drag, even if the pointer returns to the original card.
xdotool mousemove --window "$window" 300 240 mousedown 1 sleep .15 \
  mousemove --window "$window" 740 260 sleep .25 key Escape sleep .25 \
  mousemove --window "$window" 300 240 mouseup 1 sleep .35
if grep -Fq "Editing Add a command menu" /tmp/shell.log; then exit 1; fi
xdotool click 1
wait_for_log "Editing Add a command menu"
[[ $(grep -Fc "Moved ENG-" /tmp/shell.log) == 2 ]]
if grep -q ERROR /tmp/shell.log; then exit 1; fi
