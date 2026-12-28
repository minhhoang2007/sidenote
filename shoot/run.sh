set -x
mkdir -p shots ~/.local/bin ~/Documents/Study; printf '#!/bin/sh\n' > ~/.local/bin/claude; printf '#!/bin/sh\n' > ~/.local/bin/gemini; printf '#!/bin/sh\ncat %s\n' "$PWD/shoot/gpt.json" > ~/.local/bin/codex; chmod +x ~/.local/bin/*; cp shoot/*.pdf shoot/*.md shoot/*.cpp ~/Documents/Study/
rustup target add aarch64-apple-darwin; ./build.sh || exit 1
app=$PWD/dist/Sidenote.app; HOMEBREW_NO_AUTO_UPDATE=1 brew install cliclick >/dev/null 2>&1
clang -fobjc-arc -framework Foundation -framework CoreGraphics -undefined dynamic_lookup shoot/vd.m -o vd && (./vd > vd.txt 2>&1 &) ; sleep 8; cat vd.txt; read ok X Y W H PX < vd.txt
[ "$ok" = 1 ] || { X=0; Y=0; }
defaults write com.apple.dock autohide -bool true; defaults write -g AppleShowScrollBars -string WhenScrolling; killall Dock
cat > win.swift <<'S'
import CoreGraphics
let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
func s(_ d: [String: Any]) -> Double { let b = d["kCGWindowBounds"] as! [String: Double]; return b["Width"]! * b["Height"]! }
print(l.filter { $0["kCGWindowOwnerName"] as? String == "Sidenote" && $0["kCGWindowLayer"] as? Int == 0 }.max { s($0) < s($1) }?["kCGWindowNumber"] as? Int ?? 0)
S
swiftc win.swift -o win
P="$HOME/Documents/Study/Fourier Analysis.pdf"
SIDENOTE_PORT=4999 $app/Contents/MacOS/sidenote-server & sv=$!; sleep 1
id=$(curl -s -X POST --data-binary @"$P" "http://127.0.0.1:4999/api/docs?name=Fourier%20Analysis.pdf&path=$HOME/Documents/Study/Fourier%20Analysis.pdf" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
curl -s -X PUT http://127.0.0.1:4999/api/settings -d '{"model":"claude:opus"}'; kill $sv
D=~/.sidenote/docs/$id; cp shoot/marks.json $D/; cp shoot/snip.png $D/snips/snip1
ui(){ osascript -e "tell application \"System Events\" to tell process \"Sidenote\" to click menu item \"$2\" of menu 1 of menu bar item \"$1\" of menu bar 1"; sleep ${3:-1.5}; }
size(){ osascript -e "tell application \"System Events\" to tell process \"Sidenote\" to set position of window 1 to {$((X+100)), $((Y+60))}" -e 'tell application "System Events" to tell process "Sidenote" to set size of window 1 to {1240, 850}'; sleep 2; }
opens(){ echo '{"n":3,"y":0}' > $D/view.json; open -a $app ~/Documents/Study/Tree-DP.md; sleep 5; size; open -a $app "$P"; sleep 5; open -a $app ~/Documents/Study/dsu.cpp; sleep 4; open -a $app "$P"; sleep 2; size; ui View "Zoom to Fit"; ui Go "Go to Page…"; osascript -e 'tell application "System Events" to keystroke "3"' -e 'tell application "System Events" to key code 36'; sleep 3; }
for m in light dark; do
  osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $([ $m = dark ] && echo true || echo false)"; sleep 1
  cp shoot/chat.json $D/chat.json; opens; cliclick m:$((X+50)),$((Y+1100)); sleep 2; screencapture -x -o -l$(./win) shots/$m.png
  osascript -e 'tell application "Sidenote" to quit'; sleep 3
done
echo '[]' > $D/chat.json; opens
ui Tools "Snip and Ask"; cliclick -e 40 dd:$((X+318)),$((Y+331)) w:100 dm:$((X+500)),$((Y+400)) w:60 dm:$((X+908)),$((Y+563)) w:200; screencapture -x -o -l$(./win) shots/snip.png; cliclick du:$((X+908)),$((Y+563)); sleep 2; screencapture -x -o -l$(./win) shots/attached.png
osascript -e 'tell application "Sidenote" to quit'; sleep 3
cp shoot/chat.json $D/chat.json; python3 - <<'S'
import json,os
p=os.path.expanduser('~/.sidenote/settings.json'); d=json.load(open(p)); d['model']='codex:gpt-6.3-astra@high'; json.dump(d,open(p,'w'))
S
opens; cliclick c:$((X+1200)),$((Y+800)); sleep 2; cliclick c:$((X+1010)),$((Y+888)); sleep 4; screencapture -x -o -l$(./win) shots/models.png
true
