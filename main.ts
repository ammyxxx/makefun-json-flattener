// Nested JSON -> dotted CSV. CJS + lean shape-walk; see README.
const fs=require('fs');
const inDir=process.env.MAKEFUN_INPUT_DIR||'/input',outDir=process.env.MAKEFUN_OUTPUT_DIR||'/output';
let name='';for(const n of fs.readdirSync(inDir))if(n.endsWith('.in')){if(name)throw new Error('multiple .in');name=n}
if(!name)throw new Error('no .in');
const out=outDir+'/'+name.slice(0,-3)+'.out';
const raw=fs.readFileSync(inDir+'/'+name,'utf8');
let data;
try{data=JSON.parse(raw)}catch(e){if(raw.trim()===''){fs.writeFileSync(out,'');process.exit(0)}throw e}
if(!Array.isArray(data))data=[data];
if(!data.length){fs.writeFileSync(out,'');process.exit(0)}
const special=/[",\n\r]/,bad=/["\\\u0000-\u001f\ud800-\udfff]/;
function field(v){
 if(v===null)return'';
 const t=typeof v;
 if(t==='string')return special.test(v)?'"'+v.replaceAll('"','""')+'"':v;
 if(t==='number')return''+v;
 if(t==='boolean')return v?'true':'false';
 const len=v.length;if(!len)return'[]';
 let as=true,an=true;
 for(let i=0;i<len;i++){const e=v[i],et=typeof e;
  if(et==='string'){an=false;if(as&&bad.test(e))as=false}
  else if(et==='number')as=false;
  else{as=an=false;break}}
 if(as)return'"[""'+v.join('"",""')+'""]"';
 if(an){const s='['+v.join(',')+']';return len>1?'"'+s+'"':s}
 const s=JSON.stringify(v);
 return special.test(s)?'"'+s.replaceAll('"','""')+'"':s;
}
const esc=s=>special.test(s)?'"'+s.replaceAll('"','""')+'"':s;
// Shape walk fast path (homogeneous rows), no codegen.
const first=data[0];
if(first!==null&&typeof first==='object'&&!Array.isArray(first)){
 try{
  const paths=[],leaves=[];
  const build=(obj,pre,depth)=>{
   if(depth>100)throw 0;
   const keys=Object.keys(obj),kids=new Array(keys.length);
   for(let i=0;i<keys.length;i++){
    const v=obj[keys[i]],p=pre?pre+'.'+keys[i]:keys[i];
    if(v!==null&&typeof v==='object'&&!Array.isArray(v))kids[i]=build(v,p,depth+1);
    else{const leaf={pos:0,t:v===null?'null':typeof v};kids[i]=leaf;paths.push(p);leaves.push(leaf)}
   }
   return{keys,kids};
  };
  const root=build(first,'',0);
  if(paths.length&&paths.length<=1024){
   const order=paths.map((p,i)=>i).sort((a,b)=>paths[a]<paths[b]?-1:1);
   for(let i=1;i<order.length;i++)if(paths[order[i]]===paths[order[i-1]])throw 0;
   order.forEach((li,pos)=>leaves[li].pos=pos);
   const cells=new Array(paths.length),lines=new Array(data.length+1);
   lines[0]=order.map(i=>esc(paths[i])).join(',');
   let ok=true;
   const walk=(node,obj)=>{
    if(obj===null||typeof obj!=='object'||Array.isArray(obj))return false;
    let n=0;for(const k in obj)n++;
    if(n!==node.keys.length)return false;
    for(let i=0;i<node.keys.length;i++){
     const v=obj[node.keys[i]],kid=node.kids[i];
     if(kid.keys){if(!walk(kid,v))return false}
     else{
      if(v===undefined||(v!==null&&typeof v==='object'&&!Array.isArray(v)))return false;
      const t=kid.t;
      cells[kid.pos]=t==='number'&&typeof v==='number'?''+v:t==='string'&&typeof v==='string'?esc(v):t==='boolean'&&(v===true||v===false)?(v?'true':'false'):field(v);
     }
    }
    return true;
   };
   for(let r=0;r<data.length;r++){
    if(!walk(root,data[r])){ok=false;break}
    lines[r+1]=cells.join(',');
   }
   if(ok){fs.writeFileSync(out,lines.join('\r\n')+'\r\n');process.exit(0)}
  }
 }catch(e){if(e!==0&&!(e instanceof RangeError))throw e}
}
// General path: iterative flatten, two passes, no row storage.
const colIdx=new Map(),cols=[];
const stackO=[],stackP=[];
for(let pass=0;pass<2;pass++){
 var lines,cells,remap;
 if(pass===1){
  const order=cols.map((c,i)=>i).sort((a,b)=>cols[a]<cols[b]?-1:1);
  remap=new Array(cols.length);order.forEach((v,i)=>remap[v]=i);
  lines=new Array(data.length+1);lines[0]=order.map(i=>esc(cols[i])).join(',');
  cells=new Array(cols.length);
 }
 for(let r=0;r<data.length;r++){
  const row=data[r];
  if(pass===1)cells.fill('');
  if(row!==null&&typeof row==='object'&&!Array.isArray(row)){
   stackO.push(row);stackP.push('');
   while(stackO.length){
    const obj=stackO.pop(),pre=stackP.pop();
    for(const k in obj){
     const v=obj[k],p=pre?pre+'.'+k:k;
     if(v!==null&&typeof v==='object'&&!Array.isArray(v)){stackO.push(v);stackP.push(p)}
     else if(pass===0){if(!colIdx.has(p)){colIdx.set(p,cols.length);cols.push(p)}}
     else cells[remap[colIdx.get(p)]]=field(v);
    }
   }
  }
  if(pass===1)lines[r+1]=cells.join(',');
 }
}
fs.writeFileSync(out,lines.join('\r\n')+'\r\n');
process.exit(0);
