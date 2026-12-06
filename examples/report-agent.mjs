// node examples/report-agent.mjs payload.json [connection.json]
import {readFile} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
const payloadFile=process.argv[2]
if(!payloadFile)throw Error('Usage: node report-agent.mjs payload.json [connection.json]')
const configFile=process.argv[3]||path.join(process.env.APPDATA||path.join(os.homedir(),'.config'),'local-hub','agent-connection.json')
const config=JSON.parse(await readFile(configFile,'utf8'))
const payload=JSON.parse(await readFile(payloadFile,'utf8'))
const response=await fetch(config.url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+config.key},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)})
const result=await response.json()
if(!response.ok)throw Error(result.error||'Report failed')
console.log(JSON.stringify(result))
