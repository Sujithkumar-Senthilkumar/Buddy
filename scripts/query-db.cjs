// Use the ABI-137 backup binary so system Node (v24, ABI 137) can load it.
// Uses process.dlopen to load the backup .node directly — no file copy needed.
// This means the script works even while the VS Code extension is running
// (the extension locks better_sqlite3.node, but NOT the _137 backup).
const Module = require('module');
const {createRequire} = require('module');
const nativeReq = createRequire(__filename);

const abiBackup = 'D:/AI/Buddy/node_modules/.pnpm/better-sqlite3@12.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3_137.node';
const mainPath  = 'D:/AI/Buddy/node_modules/.pnpm/better-sqlite3@12.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3.node';

// Intercept the .node loader for only the main better-sqlite3 binary path.
// When Node resolves better_sqlite3.node, we redirect dlopen to the 137 backup.
const origNodeExt = Module._extensions['.node'];
Module._extensions['.node'] = function(mod, filename) {
  if (filename.replace(/\\/g, '/') === mainPath) {
    process.dlopen(mod, abiBackup.replace(/\//g, require('path').sep));
  } else {
    origNodeExt(mod, filename);
  }
};

// Clear any cached resolution so our patched loader is used
delete require.cache[require.resolve('better-sqlite3')];
const D = nativeReq('better-sqlite3');
// Restore the original loader
Module._extensions['.node'] = origNodeExt;
// Accept path from CLI arg: node query-db.cjs "D:\MyProject\.buddy\memory\buddy.db"
// Falls back to the old global-storage path if no arg given.
const dbPath = process.argv[2] ?? 'C:/Users/SujithkumarSenthilKu/AppData/Roaming/Code/User/globalStorage/buddy-ai.buddy/buddy.db';
console.log('DB path:', dbPath);
const db=new D(dbPath,{readonly:true});
const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log('Tables:', tables.map(r=>r.name).join(', '));
const cnt=db.prepare('SELECT COUNT(*) as c FROM memories').get();
console.log('Total memory rows:', cnt.c);
console.log('\nLast 5 entries:');
db.prepare('SELECT tier, key, SUBSTR(content,1,120) as preview FROM memories ORDER BY rowid DESC LIMIT 5').all()
  .forEach(r => console.log(`  [${r.tier}] ${r.key}\n    ${r.preview}\n`));
db.close();
