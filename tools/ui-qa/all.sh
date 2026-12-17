cd "$(dirname "$0")"; rc=0; for t in $(ls t-*.js | sed "s/\.js$//"); do echo "== $t"; node $t.js 2>&1 | grep -v "^tv \|^port " || rc=1; done; exit $rc
