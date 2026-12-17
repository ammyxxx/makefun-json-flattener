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
 if(t==='string')return esc(v);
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
const esc=s=>{if(s.length<=32){for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);
  if(c===44||c===34||c===10||c===13)return'"'+s.replaceAll('"','""')+'"'}return s}
 return special.test(s)?'"'+s.replaceAll('"','""')+'"':s};
const first=data[0];
if(first!==null&&typeof first==='object'&&!Array.isArray(first)){
 try{
  const paths=[],leaves=[];
  const build=(obj,pre,depth)=>{
   if(depth>4000)throw 0;
   const keys=Object.keys(obj),kids=new Array(keys.length);
   for(let i=0;i<keys.length;i++){
    const v=obj[keys[i]],p=pre?pre+'.'+keys[i]:keys[i];
    if(v!==null&&typeof v==='object'&&!Array.isArray(v))kids[i]=build(v,p,depth+1);
    else{const leaf={pos:0,t:v===null?0:typeof v==='number'?1:typeof v==='string'?2:typeof v==='boolean'?3:0};
     kids[i]=leaf;paths.push(p);leaves.push(leaf)}
   }
   return{keys,kids,n:keys.length};
  };
  const root=build(first,'',0);
  if(paths.length&&paths.length<=8192){
   const order=paths.map((p,i)=>i).sort((a,b)=>paths[a]<paths[b]?-1:1);
   for(let i=1;i<order.length;i++)if(paths[order[i]]===paths[order[i-1]])throw 0;
   order.forEach((li,pos)=>leaves[li].pos=pos);
   const cells=new Array(paths.length),lines=new Array(data.length+1);
   lines[0]=order.map(i=>esc(paths[i])).join(',');
   let ok=true;
   const walk=(node,obj)=>{
    if(obj===null||typeof obj!=='object'||Array.isArray(obj))return false;
    let c=0;for(const k in obj)c++;
    if(c!==node.n)return false;
    const keys=node.keys,kids=node.kids;
    for(let i=0;i<keys.length;i++){
     const v=obj[keys[i]],kid=kids[i];
     if(kid.keys){if(!walk(kid,v))return false}
     else{
      if(v===undefined||(v!==null&&typeof v==='object'&&!Array.isArray(v)))return false;
      const t=kid.t;
      cells[kid.pos]=t===1&&typeof v==='number'?''+v:t===2&&typeof v==='string'?esc(v):t===3&&(v===true||v===false)?(v?'true':'false'):field(v);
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
const cols=[],colIdx=new Map();
const root={m:new Map(),col:-1,path:''};
const stackO=[],stackN=[];
let lines,cells,remap;
for(let pass=0;pass<2;pass++){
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
   stackO.push(row);stackN.push(root);
   while(stackO.length){
    const obj=stackO.pop(),node=stackN.pop();
    for(const k in obj){
     let child=node.m.get(k);
     if(child===undefined){
      child={m:new Map(),col:-1,path:node.path?node.path+'.'+k:k};
      node.m.set(k,child);
     }
     const v=obj[k];
     if(v!==null&&typeof v==='object'&&!Array.isArray(v)){stackO.push(v);stackN.push(child)}
     else if(pass===0){
      if(child.col<0){
       let col=colIdx.get(child.path);
       if(col===undefined){col=cols.length;colIdx.set(child.path,col);cols.push(child.path)}
       child.col=col;
      }
     }
     else cells[remap[child.col]]=field(v);
    }
   }
  }
  if(pass===1)lines[r+1]=cells.join(',');
 }
}
fs.writeFileSync(out,lines.join('\r\n')+'\r\n');
process.exit(0);
