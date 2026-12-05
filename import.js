"use strict";
// Reads a GPay / PhonePe / Paytm payment-history screenshot on this phone (nothing is uploaded anywhere)
// and returns the rows it found: who you paid, how much, which day, money in or out.
(()=>{
const BASE=new URL("vendor/ocr/",document.baseURI).href;
const MONTHS=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
const LABEL=/^(paid|to|received|from|debited|credited|sent|transferred|money|you|by|via|upi|bank|account|a\/c|successful|success|completed|payment|pay|again)$/i;
const STATUS_BAD=/\b(failed|declined|pending|cancelled|canceled|reversed|expired|processing)\b/i;
const IN_WORDS=/\b(received|credited|refund(ed)?|cashback)\b/i;
let worker=null, loading=null;

function loadScript(src){ return new Promise((ok,bad)=>{ const s=document.createElement("script"); s.src=src; s.onload=ok; s.onerror=()=>bad(new Error("Couldn't load the screenshot reader. Check your internet once, then it works offline.")); document.head.appendChild(s); }); }
async function getWorker(progress){
  if(worker) return worker;
  if(!loading) loading=(async()=>{
    if(!window.Tesseract) await loadScript(BASE+"tesseract.min.js?v=1");
    const w=await Tesseract.createWorker("eng",1,{workerPath:BASE+"worker.min.js",corePath:BASE,langPath:BASE.replace(/\/$/,""),workerBlobURL:false,gzip:true,
      logger:m=>{ if(progress&&m&&m.status&&/load|initial/i.test(m.status)) progress("Getting the reader ready (first time only)…"); }});
    worker=w; return w; })().catch(e=>{ loading=null; throw e; });
  return loading;
}

const lev=(a,b)=>{ const d=Array.from({length:a.length+1},(_,i)=>[i]); for(let j=1;j<=b.length;j++) d[0][j]=j;
  for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++) d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1)); return d[a.length][b.length]; };
function monthOf(tok){ const t=tok.toLowerCase().replace(/[^a-z]/g,"").slice(0,3); if(t.length<3) return -1;
  const ex=MONTHS.indexOf(t); if(ex>=0) return ex; const near=MONTHS.map((m,i)=>[lev(m,t),i]).filter(x=>x[0]<=1);
  return near.length===1?near[0][1]:-1; }
const iso=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
// "3 Dec", "03 Dec 2026", "Dec 3", "Today", "Yesterday, 9:41 PM" → yyyy-mm-dd
function parseDate(text,ref){
  const t=text.replace(/[|,]/g," ").replace(/(\d)([A-Za-z])/g,"$1 $2").replace(/([A-Za-z])(\d)/g,"$1 $2");
  if(/\btoday\b/i.test(t)) return iso(ref);
  if(/\byesterday\b/i.test(t)){ const d=new Date(ref); d.setDate(d.getDate()-1); return iso(d); }
  const toks=t.split(/\s+/).filter(Boolean);
  for(let i=0;i<toks.length;i++){
    const m=monthOf(toks[i]); if(m<0||!/^[A-Za-z]/.test(toks[i])) continue;
    let day=null, yr=null;
    if(i>0&&/^\d{1,2}$/.test(toks[i-1])) day=+toks[i-1]; else if(/^\d{1,2}$/.test(toks[i+1]||"")) day=+toks[i+1];
    const y=(toks[i+1]&&/^\d{4}$/.test(toks[i+1]))?toks[i+1]:(toks[i+2]&&/^\d{4}$/.test(toks[i+2]))?toks[i+2]:null; if(y) yr=+y;
    if(!day||day>31) continue;
    let d=new Date(yr||ref.getFullYear(),m,day);
    if(!yr&&d-ref>3*864e5) d=new Date(ref.getFullYear()-1,m,day);
    return iso(d);
  }
  const n=t.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
  if(n){ const y=+n[3]<100?2000+(+n[3]):+n[3]; const d=new Date(y,+n[2]-1,+n[1]); if(!isNaN(d)) return iso(d); }
  return null;
}
const isDateish=s=>(s=s.replace(/(\d)([A-Za-z])/g,"$1 $2").replace(/([A-Za-z])(\d)/g,"$1 $2"),/\b(today|yesterday)\b/i.test(s))||/\d{1,2}:\d{2}/.test(s)||(/\d/.test(s)&&s.split(/\s+/).some(w=>monthOf(w)>=0&&/^[A-Za-z]/.test(w)));
function cleanName(words){
  let w=words.map(x=>x.text.trim()).filter(Boolean);
  while(w.length&&!/[A-Za-z]{2,}/.test(w[0])) w.shift();             // avatar letters / icons read as junk
  w=w.filter(x=>!LABEL.test(x.replace(/[^A-Za-z\/]/g,"")));
  const s=w.join(" ").replace(/[^A-Za-z0-9&@.'\/\- ]/g," ").replace(/\s+/g," ").replace(/\.{2,}$|…$/,"").trim();
  return /[A-Za-z]{2,}/.test(s)?s.slice(0,60):"";
}

// Turn the screenshot into a clean light-background picture, ~1080px wide.
async function toCanvas(file){
  const bmp=await createImageBitmap(file);
  const scale=Math.min(3,Math.max(1,1080/bmp.width));
  const c=document.createElement("canvas"); c.width=Math.round(bmp.width*scale); c.height=Math.round(bmp.height*scale);
  if(c.width*c.height>12e6) throw new Error("That picture is too big. Use a normal phone screenshot.");
  const x=c.getContext("2d",{willReadFrequently:true}); x.imageSmoothingQuality="high"; x.drawImage(bmp,0,0,c.width,c.height); bmp.close&&bmp.close();
  const im=x.getImageData(0,0,c.width,c.height), p=im.data; let sum=0;
  for(let i=0;i<p.length;i+=4) sum+=0.299*p[i]+0.587*p[i+1]+0.114*p[i+2];
  const dark=sum/(p.length/4)<110;
  const green=new Uint8Array(c.width*c.height);   // where the text is green (money received)
  for(let i=0,j=0;i<p.length;i+=4,j++){
    const r=p[i],g=p[i+1],b=p[i+2]; if(g>r+40&&g>b+15) green[j]=1;
    let l=0.299*r+0.587*g+0.114*b; if(dark) l=255-l; p[i]=p[i+1]=p[i+2]=l;
  }
  x.putImageData(im,0,0);
  return {c,x,green};
}
// Amount pictures start with ₹ (and maybe + or −), which the reader can't read. Find the glyphs by their
// columns of ink, drop the sign and the ₹, and read just the digits.
function amountRuns(src,bb,lhRef){
  // look a bit further left than the reader's word box: it sometimes splits "₹8,482" into pieces
  const lh=Math.max(bb.y1-bb.y0,lhRef||0), pad=Math.round(lh*0.6), x0=Math.max(Math.round(src.c.width*0.3),bb.x0-Math.round(8*lh)), y0=Math.max(0,bb.y0-pad), w=src.c.width-x0, h=Math.min(src.c.height,bb.y1+pad)-y0;
  if(w<4||h<4) return null;
  const d=src.x.getImageData(x0,y0,w,h).data; let mn=255,mx=0;
  for(let cy=0;cy<h;cy++) for(let cx=Math.max(0,bb.x0-x0);cx<Math.min(w,bb.x1-x0);cx++){ const v=d[(cy*w+cx)*4]; mn=Math.min(mn,v); mx=Math.max(mx,v); }
  if(mx-mn<40) return null;
  const thr=(mn+mx)/2, ink=(cx,cy)=>d[(cy*w+cx)*4]<thr;
  // only the text line the amount sits on (not "Debited from" just below it)
  const bx0=Math.max(0,bb.x0-x0), bx1=Math.min(w,bb.x1-x0), rowInk=cy=>{ for(let cx=bx0;cx<bx1;cx++) if(ink(cx,cy)) return true; return false; };
  let ya=Math.max(0,Math.min(h-1,Math.round((bb.y0+bb.y1)/2-y0))), yb=ya;
  if(!rowInk(ya)){ let k=1; while(k<h&&!(ya-k>=0&&rowInk(ya-k))&&!(ya+k<h&&rowInk(ya+k))) k++; ya=yb=(ya-k>=0&&rowInk(ya-k))?ya-k:Math.min(h-1,ya+k); }
  while(ya>0&&(rowInk(ya-1)||(ya>1&&rowInk(ya-2)))) ya--;
  while(yb<h-1&&(rowInk(yb+1)||(yb<h-2&&rowInk(yb+2)))) yb++;
  const all=[]; let cur=null;
  for(let cx=0;cx<w;cx++){ let top=-1,bot=-1; for(let cy=ya;cy<=yb;cy++) if(ink(cx,cy)){ if(top<0) top=cy; bot=cy; }
    if(top>=0){ if(!cur) cur={a:cx,b:cx,top,bot}; else { cur.b=cx; cur.top=Math.min(cur.top,top); cur.bot=Math.max(cur.bot,bot); } }
    else if(cur){ all.push(cur); cur=null; } }
  if(cur) all.push(cur);
  if(!all.length) return null;
  // the amount is the rightmost group of glyphs with only small gaps between them
  const mid=(bb.x0+bb.x1)/2-x0; let c=all.findIndex(r=>r.b>=mid); if(c<0) c=all.length-1;
  let lo=c, hi=c; const g=Math.max(3,0.38*lh);
  while(lo>0&&all[lo].a-all[lo-1].b<=g) lo--;
  while(hi<all.length-1&&all[hi+1].a-all[hi].b<=g) hi++;
  const runs=all.slice(lo,hi+1);
  if(runs.length<2) return null;
  const H=Math.max(...runs.map(r=>r.bot-r.top));
  let i=0, sign=0, gl=0;
  const T=Math.min(...runs.map(r=>r.top)), B=Math.max(...runs.map(r=>r.bot));
  while(i<runs.length-1&&runs[i].bot-runs[i].top<0.86*H){ const r=runs[i]; sign=i===0&&runs[i+1].bot-runs[i+1].top>=0.86*H?((r.bot-r.top)>(r.b-r.a)*0.5?1:-1):0; i++; } // + or − float in the middle
  for(const r of runs) for(let cx=r.a;cx<=r.b;cx++) for(let cy=r.top;cy<=r.bot;cy++){ if(src.green[(y0+cy)*src.c.width+x0+cx]) gl++; }
  const body=runs.slice(i); if(body.length<2) return null;
  return {x0,y0,H,sign,green:gl>12,body,ends:body.slice(0,4).map(r=>r.b-body[0].a)};
}
// The ₹ is the first glyph and is about the same width (relative to the text height) in every row of one
// screenshot. Take its width from the rows, as a share of the text height, and cut there in each row.
function rupeeRatio(list){
  const rs=list.map(r=>{ const k=r.body.findIndex(x=>x.b-r.body[0].a>=0.38*r.H); return k>=0&&k<r.body.length-1?(r.body[k].b-r.body[0].a)/r.H:null; }).filter(v=>v!=null).sort((a,b)=>a-b);
  return rs.length?rs[rs.length>>1]:null;
}
function amountCanvas(src,r,cut,s){
  let j;
  if(cut!=null){ const t=cut*r.H; let k=0,bd=1e9; r.body.forEach((x,i)=>{ const d=Math.abs(x.b-r.body[0].a-t); if(d<bd&&i<r.body.length-1){ bd=d; k=i; } }); j=k+1; }
  else { j=1; while(j<r.body.length-1&&r.body[j-1].b-r.body[0].a<0.38*r.H) j++; }  // a ₹ split in two pieces
  if(j<1||j>=r.body.length) return null;
  const keep=r.body.slice(j), a=keep[0].a, b=keep[keep.length-1].b;
  const top=Math.min(...keep.map(x=>x.top)), bot=Math.max(...keep.map(x=>x.bot));
  const P=Math.round(r.H*0.5)+4, out=document.createElement("canvas");
  out.width=(b-a+1+2*P)*s; out.height=(bot-top+1+2*P)*s;
  const o=out.getContext("2d"); o.fillStyle="#fff"; o.fillRect(0,0,out.width,out.height); o.imageSmoothingQuality="high";
  o.drawImage(src.c,r.x0+a,r.y0+top,b-a+1,bot-top+1,P*s,P*s,(b-a+1)*s,(bot-top+1)*s);
  { const im=o.getImageData(0,0,out.width,out.height), q=im.data; let lo=255,hi=0;
    for(let k=0;k<q.length;k+=4){ lo=Math.min(lo,q[k]); hi=Math.max(hi,q[k]); }
    const sc2=255/Math.max(1,hi-lo); for(let k=0;k<q.length;k+=4){ const v=(q[k]-lo)*sc2; q[k]=q[k+1]=q[k+2]=v; } o.putImageData(im,0,0); }   // faint grey text → black
  out.keep=keep; out.digits=keep.filter(x=>x.bot-x.top>0.6*r.H).length;   // tall glyphs = digits (commas and dots are short)
  return out;
}

// a glyph as a small 14×20 picture plus its shape, for comparing digits with each other
function glyphFeat(src,r,g){
  const w=g.b-g.a+1, h=g.bot-g.top+1, c=document.createElement("canvas"); c.width=14; c.height=20;
  const x=c.getContext("2d",{willReadFrequently:true}); x.fillStyle="#fff"; x.fillRect(0,0,14,20); x.imageSmoothingQuality="high";
  x.drawImage(src.c,r.x0+g.a,r.y0+g.top,w,h,0,0,14,20);
  const d=x.getImageData(0,0,14,20).data, f=new Float32Array(281);
  let mx=1e-6; for(let i=0;i<280;i++){ f[i]=255-d[i*4]; mx=Math.max(mx,f[i]); }
  for(let i=0;i<280;i++) f[i]/=mx;
  f[280]=Math.min(2,w/h)*4;   // a "1" is much narrower than other digits
  return f;
}
function knn(x,samples){
  const ds=samples.filter(s=>s!==x&&s.f).map(s=>{ let d=0; for(let i=0;i<281;i++) d+=Math.abs(s.f[i]-x.f[i]); return [d/281,s.label]; }).sort((a,b)=>a[0]-b[0]);
  if(!ds.length||ds[0][0]>0.06) return null;               // nothing that looks like it
  const near=ds.filter(d=>d[0]<=Math.max(ds[0][0]*1.6,0.03)).slice(0,5), v={};
  near.forEach(([d,l])=>v[l]=(v[l]||0)+1/(d+0.01));
  return Object.entries(v).sort((a,b)=>b[1]-a[1])[0][0];
}
function lineWords(data){
  const lines=[];
  for(const b of data.blocks||[]) for(const p of b.paragraphs||[]) for(const l of p.lines||[]){
    const ws=(l.words||[]).filter(w=>w.text&&w.text.trim()).map(w=>({text:w.text.trim(),bbox:w.bbox,conf:w.confidence}));
    if(ws.length) lines.push(ws);
  }
  return lines;
}

async function read(file,progress,refDate){
  const ref=refDate||new Date();
  progress&&progress("Opening the screenshot…");
  const src=await toCanvas(file); const W=src.c.width, H=src.c.height;
  const w=await getWorker(progress);
  progress&&progress("Reading the screenshot…");
  await w.setParameters({tessedit_pageseg_mode:"11",tessedit_char_whitelist:""});
  const {data}=await w.recognize(src.c,{},{blocks:true,text:false});
  const lines=lineWords(data).map(ws=>({ws,y0:Math.min(...ws.map(x=>x.bbox.y0)),y1:Math.max(...ws.map(x=>x.bbox.y1))}));
  // where names start: the left edge most text lines share
  const xs=lines.flatMap(l=>l.ws.filter(x=>/[A-Za-z]{2,}/.test(x.text)).map(x=>x.bbox.x0)).filter(v=>v>W*0.08&&v<W*0.4).map(v=>Math.round(v/(W*0.02)));
  const cnt={}; xs.forEach(v=>cnt[v]=(cnt[v]||0)+1);
  const nameX=xs.length?(+Object.entries(cnt).sort((a,b)=>b[1]-a[1])[0][0])*W*0.02:W*0.15;
  // amounts: right-aligned pieces of text on the right side
  const anchors=[];
  for(const l of lines){
    if(l.y1<H*0.045) continue;                         // status bar
    const cand=l.ws.filter(x=>x.bbox.x0>W*0.5&&!LABEL.test(x.text.replace(/[^A-Za-z\/]/g,""))&&!STATUS_BAD.test(x.text)).sort((a,b)=>b.bbox.x1-a.bbox.x1);
    if(!cand.length) continue;
    const right=[cand[0]], lh=cand[0].bbox.y1-cand[0].bbox.y0;   // the amount: rightmost piece plus anything touching it
    for(const x of cand.slice(1)){ if(right[right.length-1].bbox.x0-x.bbox.x1<0.6*lh) right.push(x); else break; }
    const bb={x0:Math.min(...right.map(x=>x.bbox.x0)),y0:Math.min(...right.map(x=>x.bbox.y0)),x1:Math.max(...right.map(x=>x.bbox.x1)),y1:Math.max(...right.map(x=>x.bbox.y1))};
    if(bb.x1<W*0.8) continue;
    if(/[A-Za-z]{4,}/.test(right.map(x=>x.text).join(""))) continue;   // words, not money
    anchors.push({bb,line:l,raw:right.map(x=>x.text).join("")});
  }
  progress&&progress(`Reading ${anchors.length} amount${anchors.length===1?"":"s"}…`);
  await w.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789.,"});
  const found=[];
  const hs=anchors.map(a=>a.bb.y1-a.bb.y0).sort((a,b)=>a-b), lhRef=hs[hs.length>>1]||0;
  anchors.forEach(a=>a.runs=amountRuns(src,a.bb,lhRef));
  const Hs=anchors.filter(a=>a.runs).map(a=>a.runs.H).sort((a,b)=>a-b), Hmed=Hs[Hs.length>>1]||0;
  anchors.forEach(a=>{ if(a.runs&&(a.runs.H<0.7*Hmed||a.runs.H>1.25*Hmed)) a.runs=null; });   // specks, pictures and big month totals, not payments
  const withRuns=[];
  anchors.filter(a=>a.runs).forEach(a=>{ const r=a.runs, s0=r.x0+r.body[0].a, s1=r.x0+r.body[r.body.length-1].b, yc=r.y0+(r.body[0].top+r.body[0].bot)/2;
    a.span=[s0,s1,yc]; if(!withRuns.some(b=>Math.abs(b.span[2]-yc)<r.H*0.6&&b.span[0]<s1&&s0<b.span[1])) withRuns.push(a); });
  const cut=rupeeRatio(withRuns.map(a=>a.runs));
  const clean=t=>{ t=(t||"").replace(/\s/g,"").replace(/,/g,""); t=t.replace(/\.(?=.*\.)/g,""); return /^\d{1,7}(\.\d{1,2})?$/.test(t)?t:null; };
  // First read all amounts together as one column (with the ₹ signs blanked out): the reader does
  // best with more text around. Then re-read any row whose digit count doesn't match what we see.
  const colRead=new Map();
  {
    const SC=2, strip=document.createElement("canvas"); strip.width=W*SC; strip.height=H*SC;
    const o=strip.getContext("2d"); o.fillStyle="#fff"; o.fillRect(0,0,strip.width,strip.height); o.imageSmoothingQuality="high";
    const parts=[];
    for(const a of withRuns){ const cv=amountCanvas(src,a.runs,cut,1); if(!cv) continue; const k=cv.keep;
      const x0=a.runs.x0+k[0].a, x1=a.runs.x0+k[k.length-1].b, y0=a.runs.y0+Math.min(...k.map(g=>g.top)), y1=a.runs.y0+Math.max(...k.map(g=>g.bot));
      const px=Math.round(a.runs.H*0.25);
      o.drawImage(src.c,x0-1,y0-px,x1-x0+3,y1-y0+2*px,(x0-1)*SC,(y0-px)*SC,(x1-x0+3)*SC,(y1-y0+2*px)*SC);
      parts.push({a,y:(y0+y1)/2,digits:cv.digits}); }
    if(parts.length){
      await w.setParameters({tessedit_pageseg_mode:"4"});
      const {data:cd}=await w.recognize(strip,{},{blocks:true,text:false});
      await w.setParameters({tessedit_pageseg_mode:"7"});
      for(const l of lineWords(cd)){ const yc=(Math.min(...l.map(x=>x.bbox.y0))+Math.max(...l.map(x=>x.bbox.y1)))/2/SC;
        const pt=parts.reduce((b,p)=>Math.abs(p.y-yc)<Math.abs(b.y-yc)?p:b); if(Math.abs(pt.y-yc)>a_h(pt)) continue;
        const t=clean(l.map(x=>x.text).join("")); if(t&&t.replace(/\D/g,"").length===pt.digits&&!colRead.has(pt.a)) colRead.set(pt.a,t); }
    }
  }
  function a_h(p){ return p.a.runs.H*0.8; }
  const reads=[];
  for(const a of withRuns){
    // read it a few ways; trust the reading whose digit count matches the glyphs we can see
    let first=null, best=colRead.get(a)||null, keep=null;
    if(best){ // second opinion from a close-up; if they disagree, ask the user to check this one
      const cv=amountCanvas(src,a.runs,cut,3); keep=cv&&cv.keep;
      const t2=cv?clean((await w.recognize(cv)).data.text):null;
      reads.push({a,keep,first:best,best,doubt:!!(t2&&+t2!==+best)}); continue; }
    for(const [sc,psm] of [[3,"7"],[2,"7"],[4,"7"],[3,"13"],[5,"7"],[2,"8"],[1.5,"7"]]){
      const cv=amountCanvas(src,a.runs,cut,sc); if(!cv) break; keep=cv.keep;
      if(psm!=="7") await w.setParameters({tessedit_pageseg_mode:psm});
      const t=clean((await w.recognize(cv)).data.text);
      if(psm!=="7") await w.setParameters({tessedit_pageseg_mode:"7"});
      if(!t) continue; if(first===null) first=t;
      if(t.replace(/\D/g,"").length===cv.digits){ best=t; break; }
    }
    if(keep) reads.push({a,keep,first,best,doubt:false});
  }
  // Every row uses the same font, so a digit should look like the same digit in the other rows.
  // Learn what each digit looks like in this screenshot and fix one-off misreads (8 read as 3 and so on).
  const samples=[];
  reads.forEach(r=>{ r.glyphs=r.keep.map(g=>({g,tall:g.bot-g.top>0.6*r.a.runs.H,f:null}));
    r.glyphs.forEach(x=>{ if(x.tall) x.f=glyphFeat(src,r.a.runs,x.g); });
    if(r.best){ const ds=r.best.replace(/\D/g,""); r.glyphs.filter(x=>x.tall).forEach((x,k)=>{ x.label=ds[k]; samples.push(x); }); } });
  for(const r of reads){
    if(r.best) continue;                       // the reader's own reading already fits
    const tall=r.glyphs.filter(x=>x.tall); if(!tall.length) continue;
    let ok=true, changed=false;
    const digits=tall.map(x=>{ const v=knn(x,samples); if(v){ if(x.label!=null&&v!==x.label) changed=true; return v; } if(x.label!=null) return x.label; ok=false; return "?"; });
    if(!ok) continue;
    // short marks: one with 1–2 digits after it is the decimal point; the rest are commas
    let txt="", after=0; const marks=[];
    r.glyphs.forEach(x=>{ if(x.tall) txt+=digits.shift(); else marks.push(txt.length); });
    const dec=marks.length?marks[marks.length-1]:-1;
    if(dec>0&&txt.length-dec>=1&&txt.length-dec<=2) txt=txt.slice(0,dec)+"."+txt.slice(dec);
    if(/^\d{1,7}(\.\d{1,2})?$/.test(txt)){ r.fixed=txt; r.changed=changed; }
  }
  for(const r of reads){
    const t=r.fixed||r.best||r.first; if(!t) continue;
    const amount=Math.round(+t*100)/100; if(!(amount>0)) continue;
    found.push({...r.a,amount,sign:r.a.runs.sign,green:r.a.runs.green,checkAmt:r.doubt||(!r.best&&!r.fixed)});
  }
  await w.setParameters({tessedit_pageseg_mode:"3",tessedit_char_whitelist:""});
  // each amount owns the text from just above it down to the next amount
  const rows=[]; let lastDate=null;
  const gap=found.length>1?Math.min(...found.slice(1).map((f,i)=>f.bb.y0-found[i].bb.y0).filter(v=>v>0)):H*0.08;
  found.forEach((f,i)=>{
    const top=f.bb.y0-Math.max(8,0.45*gap), bot=i+1<found.length?found[i+1].bb.y0-Math.max(8,0.45*gap):f.bb.y1+0.9*gap;
    const band=lines.filter(l=>(l.y0+l.y1)/2>=top&&(l.y0+l.y1)/2<bot);
    const all=band.map(l=>l.ws.map(x=>x.text).join(" ")).join(" \n ");
    if(STATUS_BAD.test(all)) return;
    let name="", date=null, monthHead=false;
    for(const l of band){
      const left=l.ws.filter(x=>x.bbox.x0>=nameX-W*0.04&&x.bbox.x1<=W*0.8&&x.bbox.x0<W*0.58);
      const txt=left.map(x=>x.text).join(" ");
      if(/^\W*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\W*(\d{4})?\W*$/i.test(txt.trim())&&!/\d{1,2}\s/.test(txt)) { monthHead=true; continue; }
      if(!date&&isDateish(txt)){ date=parseDate(txt,ref); if(date) continue; }
      if(date) continue;
      const n=cleanName(left); if(n&&!isDateish(n)) name=name?(name+" "+n).slice(0,60):n;   // long names wrap onto a second line
    }
    if(monthHead&&!name) return;                    // "December ₹5,253.92": the month's total, not a payment
    const income=f.sign>0||f.green||IN_WORDS.test(all);
    if(date) lastDate=date;
    rows.push({name:name||"",amount:f.amount,date:date||lastDate||null,dir:income?"in":"out",checkAmt:f.checkAmt});
  });
  // rows with no date take the next row's date below (lists are newest first) or today
  for(let i=rows.length-1,next=null;i>=0;i--){ if(rows[i].date) next=rows[i].date; else rows[i].date=next||iso(ref); }
  return rows;
}
window.MBImport={read,parseDate};
})();
