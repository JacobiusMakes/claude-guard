#!/bin/bash
# claude-guard: Filesystem sandbox enforcement
# Blocks writes outside project directory

TOOL_NAME="$CLAUDE_TOOL_NAME"
TOOL_INPUT="$CLAUDE_TOOL_INPUT"
CONFIG_DIR="$HOME/.claude-guard"
LOG_FILE="$CONFIG_DIR/blocked.log"
ALLOW_FILE="$CONFIG_DIR/allowlist"

# Only check write operations
case "$TOOL_NAME" in
  Write|Edit) ;;
  *) exit 0 ;;
esac

# Get the file path from tool input (it's JSON)
FILE_PATH=$(echo "$TOOL_INPUT" | /usr/local/bin/node -e "
  let d='';
  process.stdin.on('data',c=>d+=c);
  process.stdin.on('end',()=>{
    try{const j=JSON.parse(d);console.log(j.file_path||'')}
    catch{console.log('')}
  })
")

[ -z "$FILE_PATH" ] && exit 0

# Resolve to absolute path
FILE_PATH=$(cd "$(dirname "$FILE_PATH")" 2>/dev/null && pwd)/$(basename "$FILE_PATH") 2>/dev/null || FILE_PATH="$FILE_PATH"

# Get project root (git root or CWD)
PROJECT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)

# Check if path is within project
if [[ "$FILE_PATH" == "$PROJECT_ROOT"* ]]; then
  exit 0
fi

# Check allowlist
if [ -f "$ALLOW_FILE" ]; then
  while IFS= read -r allowed; do
    [ -z "$allowed" ] && continue
    if [[ "$FILE_PATH" == "$allowed"* ]]; then
      exit 0
    fi
  done < "$ALLOW_FILE"
fi

# Block the operation
mkdir -p "$CONFIG_DIR"
echo "$(date -u +"%Y-%m-%dT%H:%M:%SZ")|$TOOL_NAME|$FILE_PATH" >> "$LOG_FILE"

# Exit code 2 = block the tool
echo "BLOCKED by claude-guard: $FILE_PATH is outside project directory ($PROJECT_ROOT)"
echo "Run: claude-guard allow $(dirname "$FILE_PATH") to permit this path"
exit 2
