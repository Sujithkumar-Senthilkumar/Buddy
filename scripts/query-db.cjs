// Use the ABI-137 backup binary so system Node (v24, ABI 137) can load it.
const {createRequire}=require('module');
const Module=require('module');
const nativeReq=createRequire(__filename);

// Patch the .node loader to force-use the ABI-137 backup binary
const abiBackup='D:/AI/Buddy/node_modules/.pnpm/better-sqlite3@12.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3_137.node';
const {execFileSync}=require('child_process');

// Manually load the .node using the 137 backup
const binding=require('node:process').binding ? undefined : undefined; // unused
const D = (() => {
  // Temporarily swap the binary
  const fs=require('fs');
  const main='D:/AI/Buddy/node_modules/.pnpm/better-sqlite3@12.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3.node';
  const backup='D:/AI/Buddy/node_modules/.pnpm/better-sqlite3@12.10.0/node_modules/better-sqlite3/build/Release/better_sqlite3_137.node';
  const tmp=main+'.tmp140';
  fs.copyFileSync(main,tmp);            // save 140
  fs.copyFileSync(backup,main);         // put 137 in place
  try {
    delete require.cache[require.resolve('better-sqlite3')];
    const mod=nativeReq('better-sqlite3');
    return mod;
  } finally {
    fs.copyFileSync(tmp,main);          // restore 140
    try{fs.unlinkSync(tmp);}catch{}
  }
})();
const dbPath='C:/Users/SujithkumarSenthilKu/AppData/Roaming/Code/User/globalStorage/buddy-ai.buddy/buddy.db';
const db=new D(dbPath,{readonly:true});
const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log('Tables:', tables.map(r=>r.name).join(', '));
const cnt=db.prepare('SELECT COUNT(*) as c FROM memories').get();
console.log('Total memory rows:', cnt.c);
console.log('\nLast 5 entries:');
db.prepare('SELECT tier, key, SUBSTR(content,1,120) as preview FROM memories ORDER BY rowid DESC LIMIT 5').all()
  .forEach(r => console.log(`  [${r.tier}] ${r.key}\n    ${r.preview}\n`));
db.close();
