set -x
mkdir -p shots ~/.local/bin ~/Documents/Study; cp t/claude ~/.local/bin/claude; chmod +x ~/.local/bin/claude; cp t/answer.txt ~/; cp t/*.pdf t/*.md ~/Documents/Study/
gh release download v1.0 -p Sidenote.zip -D dl || gh release download -p Sidenote.zip -D dl
ditto -x -k dl/Sidenote.zip ~/Applications; app=~/Applications/Sidenote.app; lipo -archs $app/Contents/MacOS/*; codesign -v $app && echo signed
defaults write -g AppleInterfaceStyle Dark; osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'
SIDENOTE_PORT=4999 $app/Contents/MacOS/sidenote-server & sleep 1
B=http://127.0.0.1:4999/api; P="$HOME/Documents/Study/Cauchy-Schwarz.pdf"
id=$(curl -s --data-binary @"$P" -X POST -G --data-urlencode "name=Cauchy-Schwarz.pdf" --data-urlencode "path=$P" "$B/docs" | plutil -extract id raw -); echo "id $id"
id=$(curl -s -X POST --data-binary @"$P" "$B/docs?name=Cauchy-Schwarz.pdf&path=$HOME/Documents/Study/Cauchy-Schwarz.pdf" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])'); echo "id $id"
curl -s -X PUT "$B/docs/$id/marks" -d '[{"type":"highlight","n":1,"color":"yellow","rects":[{"x":0.12,"y":0.165,"w":0.4,"h":0.02}]},{"type":"underline","n":1,"color":"blue","rects":[{"x":0.12,"y":0.385,"w":0.5,"h":0.02}]},{"type":"pen","n":1,"color":"pink","points":[[0.65,0.2],[0.7,0.24],[0.76,0.22],[0.82,0.28]]},{"type":"note","n":1,"color":"green","x":0.7,"y":0.35,"text":"Nhớ kỹ bước này"}]'
curl -s -X POST "$B/docs/$id/ask" -d '{"model":"claude:sonnet","modelName":"Claude Sonnet","text":"Why this choice of λ?","snips":[{"n":1,"label":"p. 1","rect":{"x":0.1,"y":0.29,"w":0.6,"h":0.12},"text":"Proof. Otherwise let λ = ⟨u,v⟩/‖v‖²","image":null}],"context":"[[1]] p. 1","scope":"all"}'; sleep 2; kill %1
open -a $app "$P"; sleep 9; screencapture -x shots/1.png
open -a $app ~/Documents/Study/Tree-DP.md; sleep 6; screencapture -x shots/2.png
ui(){ osascript -e "tell application \"System Events\" to tell process \"Sidenote\" to click menu item \"$2\" of menu 1 of menu bar item \"$1\" of menu bar 1"; sleep ${3:-2}; }
osascript -e 'tell application "System Events" to tell process "Sidenote" to get name of every menu bar item of menu bar 1'
osascript -e 'tell application "System Events" to keystroke tab using {control down}'; sleep 2
ui View "Show Markup Toolbar"; screencapture -x shots/3.png
ui Tools "Snip and Ask"; screencapture -x shots/4.png; osascript -e 'tell application "System Events" to key code 53'; sleep 1
osascript -e 'tell application "System Events" to keystroke "f" using command down'; sleep 1; osascript -e 'tell application "System Events" to keystroke "lemma"'; sleep 2; screencapture -x shots/5.png
ui File Library 3; screencapture -x shots/6.png
ps aux | grep -i sidenote | grep -v grep; cat $TMPDIR/sidenote.log; ls ~/Library/Logs/DiagnosticReports | grep -i sidenote
osascript -e 'tell application "Sidenote" to quit'; sleep 2; pgrep -fl sidenote-server || echo "server gone after quit"
true
