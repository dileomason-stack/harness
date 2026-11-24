#!/bin/zsh
# Tint a Claude Code tab red in Terminal when it needs you; put it back when you reply.
#   attention.sh on    (Claude Code "Stop" and "Notification" hooks: finished its turn / wants permission)
#   attention.sh off   ("UserPromptSubmit" and "PostToolUse" hooks: you replied / approved something)
# Only Apple's Terminal app can be tinted; anywhere else (desktop app, VS Code) this quietly does nothing.
# The tab's original color is saved in workspace/attention/<tty> while it's tinted.

mode=$1
cat >/dev/null  # Claude Code sends event details on stdin; not needed here
[[ $TERM_PROGRAM == Apple_Terminal ]] || exit 0

# Which Terminal tab: the first parent process with a terminal attached (that's Claude Code itself).
pid=$PPID tty=""
for _ in 1 2 3 4 5 6; do
  t=$(ps -o tty= -p $pid 2>/dev/null | tr -d ' ')
  if [[ -n $t && $t != "??" ]]; then tty=/dev/$t; break; fi
  pid=$(ps -o ppid= -p $pid 2>/dev/null | tr -d ' ')
  [[ -z $pid || $pid == 1 ]] && break
done
[[ -z $tty ]] && exit 0

state=${0:A:h:h}/workspace/attention
flag=$state/${tty:t}

if [[ $mode == on ]]; then
  [[ -f $flag ]] && exit 0  # already red
  mkdir -p $state
  orig=$(osascript - "$tty" <<'EOF' 2>/dev/null
on run argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is (item 1 of argv) then
          set orig to background color of t
          set background color of t to {16000, 0, 0}
          return (item 1 of orig as text) & "," & (item 2 of orig as text) & "," & (item 3 of orig as text)
        end if
      end repeat
    end repeat
  end tell
end run
EOF
)
  [[ -n $orig ]] && print -r -- $orig > $flag
else
  [[ -f $flag ]] || exit 0  # not red: nothing to do (keeps this instant on every tool call)
  IFS=, read -r r g b < $flag
  rm -f $flag
  osascript - "$tty" $r $g $b <<'EOF' >/dev/null 2>&1
on run argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is (item 1 of argv) then
          set background color of t to {(item 2 of argv) as integer, (item 3 of argv) as integer, (item 4 of argv) as integer}
        end if
      end repeat
    end repeat
  end tell
end run
EOF
fi
exit 0
