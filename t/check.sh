set -x
mkdir -p shots ~/.local/bin ~/Documents/Study; cp t/claude ~/.local/bin/claude; chmod +x ~/.local/bin/claude; cp t/answer.txt ~/; cp t/*.pdf t/*.md ~/Documents/Study/
rustup target add aarch64-apple-darwin; ./build.sh || exit 1
app=$PWD/dist/Sidenote.app; HOMEBREW_NO_AUTO_UPDATE=1 brew install cliclick >/dev/null 2>&1
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'; defaults write com.apple.dock autohide -bool true; killall Dock
P="$HOME/Documents/Study/Cauchy-Schwarz.pdf"
open -a $app ~/Documents/Study/Tree-DP.md; sleep 8; open -a $app "$P"; sleep 7
ui(){ osascript -e "tell application \"System Events\" to tell process \"Sidenote\" to click menu item \"$2\" of menu 1 of menu bar item \"$1\" of menu bar 1"; sleep ${3:-1.5}; }
key(){ osascript -e "tell application \"System Events\" to $1"; sleep ${2:-1}; }
shot(){ screencapture -x shots/$1.png; }
drag(){ cliclick -e 40 dd:$1,$2 w:100 dm:$((($1+$3)/2)),$((($2+$4)/2)) w:60 dm:$3,$4 w:100 du:$3,$4; sleep 1.2; }
shot 1; ui View "Show Markup Toolbar"; ui Tools Note; cliclick c:420,240; sleep 1; key 'keystroke "remember"'; shot 2; key 'key code 53'
key 'key code 48 using control down' 2; shot 3
ui Tools "Snip and Ask"; cliclick -e 40 dd:230,200 w:100 dm:300,300 w:60 dm:520,420 w:100 du:520,420; sleep 3; shot 4
ui Window "Show Next Tab"; ui Tools "Rotate Left"; shot 5; ui Tools "Rotate Right"; ui File "Print…" 4; shot 6; key 'key code 53'
cat ~/.sidenote/docs/*/marks.json; echo; ls ~/Library/Logs/DiagnosticReports | grep -i sidenote
osascript -e 'tell application "Sidenote" to quit'; sleep 2; pgrep -fl sidenote-server || echo "server gone after quit"; true
