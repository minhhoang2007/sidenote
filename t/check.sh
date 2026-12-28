set -x
mkdir -p shots ~/.local/bin ~/Documents/Study; cp t/claude ~/.local/bin/claude; chmod +x ~/.local/bin/claude; cp t/answer.txt ~/; cp t/*.pdf t/*.md ~/Documents/Study/
rustup target add aarch64-apple-darwin; ./build.sh || exit 1
app=$PWD/dist/Sidenote.app; HOMEBREW_NO_AUTO_UPDATE=1 brew install cliclick displayplacer >/dev/null 2>&1
displayplacer list | head -60
id=$(displayplacer list | awk '/Persistent screen id/{print $4; exit}')
for r in 1920x1080 1680x1050 1600x1200 1600x900 1440x900 1280x960; do displayplacer "id:$id res:$r" && break; done; sleep 3
defaults write com.apple.dock autohide -bool true; killall Dock
cat > win.swift <<'S'
import CoreGraphics
let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
let w = l.filter { $0["kCGWindowOwnerName"] as? String == "Sidenote" && $0["kCGWindowLayer"] as? Int == 0 }.max { a, b in
  func s(_ d: [String: Any]) -> Double { let b = d["kCGWindowBounds"] as! [String: Double]; return b["Width"]! * b["Height"]! }
  return s(a) < s(b) }
print(w?["kCGWindowNumber"] as? Int ?? 0)
S
swiftc win.swift -o win
ui(){ osascript -e "tell application \"System Events\" to tell process \"Sidenote\" to click menu item \"$2\" of menu 1 of menu bar item \"$1\" of menu bar 1"; sleep ${3:-1.5}; }
key(){ osascript -e "tell application \"System Events\" to $1"; sleep ${2:-1}; }
size(){ osascript -e 'tell application "System Events" to tell process "Sidenote" to set position of window 1 to {60, 50}' -e 'tell application "System Events" to tell process "Sidenote" to set size of window 1 to {1300, 800}'; sleep 1.5; }
P="$HOME/Documents/Study/Cauchy-Schwarz.pdf"
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'
open -a $app "$P"; sleep 8; screencapture -x shots/full.png; size
ui Tools "Snip and Ask"; cliclick -e 40 dd:320,300 w:100 dm:500,350 w:60 dm:760,420 w:100 du:760,420; sleep 2
key 'keystroke "Why this choice of lambda?"'; key 'key code 36' 4; screencapture -x shots/full2.png
osascript -e 'tell application "Sidenote" to quit'; sleep 3
for d in ~/.sidenote/docs/*/; do echo '[{"type":"highlight","n":1,"color":"yellow","rects":[{"x":0.12,"y":0.1635,"w":0.437,"h":0.0215}]}]' > $d/marks.json; done
sed -i '' 's/"modelName":"Claude Sonnet"/"modelName":"Claude"/' ~/.sidenote/docs/*/chat.json
for m in dark light; do
  osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $([ $m = dark ] && echo true || echo false)"; sleep 1
  open -a $app ~/Documents/Study/Tree-DP.md; sleep 5; open -a $app "$P"; sleep 6; size; screencapture -o -l$(./win) shots/$m.png
  osascript -e 'tell application "Sidenote" to quit'; sleep 3
done
true
