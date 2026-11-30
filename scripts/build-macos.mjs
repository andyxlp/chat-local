import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'

const runtime = resolve(process.argv[2] ?? '.local/runtime')
const node = join(runtime,'bin/node')
const fixedVersion = readFileSync('.nvmrc','utf8').trim().replace(/^v/,'')
const version = execFileSync(node,['--version'],{encoding:'utf8'}).trim()
if (version !== 'v'+fixedVersion || process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('The owner candidate build requires pinned arm64 macOS Node '+fixedVersion+'.')
}
const execute = (file, args, options = {}) => execFileSync(file,args,{stdio:'inherit',...options})
const distribution = resolve(process.argv[3] ?? join(homedir(),'Downloads','ChatLocal Candidate'))
mkdirSync(distribution,{recursive:true})
const stage = mkdtempSync(join(distribution,'.build-'))
const bundle = join(stage,'ChatLocal.app')
const contents = join(bundle,'Contents')
const resources = join(contents,'Resources')
const executable = join(contents,'MacOS/ChatLocal')
for (const path of [dirname(executable),join(resources,'runtime'),join(resources,'desktop/macos'),join(resources,'scripts'),join(resources,'build')]) {
  mkdirSync(path,{recursive:true})
}
cpSync('desktop/macos/Info.plist',join(contents,'Info.plist'))
cpSync(node,join(resources,'runtime/node'))
cpSync(join(runtime,'LICENSE'),join(resources,'runtime/LICENSE'))
cpSync('LICENSE',join(resources,'LICENSE'))
cpSync('desktop/macos/bridge.mjs',join(resources,'desktop/macos/bridge.mjs'))
cpSync('scripts/synthetic-oauth.mjs',join(resources,'scripts/synthetic-oauth.mjs'))
cpSync('src',join(resources,'src'),{recursive:true,filter:source=>!source.endsWith('.c')})
for (const file of ['package.json','package-lock.json']) cpSync(file,join(resources,file))
execute(node,[join(runtime,'lib/node_modules/npm/bin/npm-cli.js'),'ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:resources})
execute('/usr/bin/clang',['-arch','arm64','-mmacosx-version-min=13.0','-Wall','-Wextra','-Werror','-O2','src/core/files/workspace-file.c','-o',join(resources,'build/workspace-file')])
execute('/usr/bin/swiftc',['-target','arm64-apple-macosx13.0','-parse-as-library','-O','desktop/macos/main.swift','-o',executable])
const buildRevision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
writeFileSync(join(resources,'BUILD-REVISION'),buildRevision+'\n')
execute('/usr/bin/xattr',['-cr',bundle])
execute('/usr/bin/codesign',['--force','--sign','-',join(resources,'runtime/node')])
execute('/usr/bin/codesign',['--force','--sign','-',join(resources,'build/workspace-file')])
execute('/usr/bin/codesign',['--force','--sign','-',bundle])
execute('/usr/bin/codesign',['--verify','--deep','--strict',bundle])
const destination = join(distribution,'ChatLocal-'+buildRevision.slice(0,7)+'-'+Date.now())
renameSync(stage,destination)
const output=join(destination,'ChatLocal.app')
console.log(output)
