/*
 * The "StudyFlow: copy progress" bookmark. It runs only when you click it on
 * apnacollege.in, reads your course outlines and per-lecture progress with the
 * same request the course player uses, and copies them to the clipboard. It
 * reads no name, email or password and sends nothing anywhere.
 */

/** Current bookmark version; the import screen asks you to replace older ones. */
export const BOOKMARK_VERSION = 3;

/** The bookmark's code. It only runs when you click it on apnacollege.in. */
export function bookmarkletSource(courseIds: string[]): string {
  const ids = JSON.stringify(courseIds);
  const code = `(function(){
if(!/(^|\\.)apnacollege\\.in$/.test(location.hostname)){alert('Open apnacollege.in (logged in), then click this bookmark again.');return;}
var ids=${ids};
var box=document.createElement('div');
box.style.cssText='position:fixed;z-index:2147483647;top:16px;right:16px;max-width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:#1c1c1e;color:#f5f5f7;font:14px -apple-system,system-ui,sans-serif;padding:16px;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.45)';
box.textContent='StudyFlow: reading your courses…';document.body.appendChild(box);
function one(id){return fetch('/api/course/'+encodeURIComponent(id)+'?contents&path-player',{credentials:'include'}).then(function(r){if(!r.ok)throw new Error(id+': '+r.status);return r.json();}).then(function(j){var c=j.course||{},up=(c.me&&c.me.unitProgress)||{},vids=c.videos||{};return{id:id,title:c.title||id,sections:Object.keys(c.sections||{}).map(function(sid){var s=c.sections[sid];return{id:sid,title:s.title||'',units:(s.learningPath||[]).map(function(u){var p=up[u.id]||{},v=vids[u.id];return[u.id,u.unitTitle||'',u.type||'',v&&v.duration?Math.round(v.duration):0,p.completed?1:0,Math.round(p.active_time||0),p.latest_time||0];})};})};});}
var work=Promise.all(ids.map(one)).then(function(courses){return JSON.stringify({app:'StudyFlow',kind:'apna',v:${BOOKMARK_VERSION},at:Date.now(),courses:courses});});
var copied=false,cp=null;
try{if(window.ClipboardItem&&navigator.clipboard&&navigator.clipboard.write){cp=navigator.clipboard.write([new ClipboardItem({'text/plain':work.then(function(t){return new Blob([t],{type:'text/plain'});})})]);cp.then(function(){copied=true;},function(){});}}catch(e){cp=null;}
work.then(function(text){var d=JSON.parse(text);
var KEY='studyflow-last-copy',prev=null;try{prev=JSON.parse(localStorage.getItem(KEY)||'null');}catch(e){}
function fin(x){return !!x[4]||((x[2]==='ivideo'||x[2]==='video')&&x[3]>0&&x[5]>=x[3]*0.9);}
var now=d.courses.map(function(c){var u=0,k=0;c.sections.forEach(function(s){s.units.forEach(function(x){u++;if(fin(x))k++;});});return{id:c.id,title:c.title,done:k,total:u};});
var base=prev&&prev.at?prev:null;if(base&&d.at-base.at<36e5)base=prev.base||null;
try{localStorage.setItem(KEY,JSON.stringify({at:d.at,courses:now.map(function(c){return{id:c.id,done:c.done,total:c.total};}),base:base?{at:base.at,courses:base.courses}:null}));}catch(e){}
function pc(k,u){return u?k*100/u:0;}
function f1(n){return (Math.round(n*10)/10).toFixed(1);}
function arrow(n){return n>0?'▲ +'+f1(n)+'%':'▼ '+f1(n)+'%';}
function when(t){var a=new Date(t),b=new Date(d.at);var days=Math.round((new Date(b.getFullYear(),b.getMonth(),b.getDate())-new Date(a.getFullYear(),a.getMonth(),a.getDate()))/864e5);if(days<=0)return 'today at '+a.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});return a.toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'})+' ('+(days===1?'yesterday':days+' days ago')+')';}
setTimeout(function(){box.innerHTML='';var h=document.createElement('b');h.textContent=copied?'Copied for StudyFlow ✓':cp?'Copying…':'Ready for StudyFlow';box.appendChild(h);
var pr=document.createElement('div');pr.style.cssText='margin:10px 0 4px';var hd=document.createElement('div');hd.style.cssText='font-weight:600;margin-bottom:4px';hd.textContent=base?'Progress since your last copy on '+when(base.at)+':':'Your progress now:';pr.appendChild(hd);
var pv={};if(base&&base.courses)base.courses.forEach(function(c){pv[c.id]=c;});var nk=0,nu=0,ok=0,ou=0,tk=0,tu=0,cmp=0;
now.forEach(function(c){var o=pv[c.id];tk+=c.done;tu+=c.total;var row=document.createElement('div');row.style.cssText='margin:6px 0';var t=document.createElement('div');t.textContent=c.title+': '+f1(pc(c.done,c.total))+'% ('+c.done+'/'+c.total+')';row.appendChild(t);
if(o){cmp++;nk+=c.done;nu+=c.total;ok+=o.done;ou+=o.total;var dd=c.done-o.done,dp=pc(c.done,c.total)-pc(o.done,o.total),parts=[];if(Math.abs(dp)>=0.05)parts.push(arrow(dp));parts.push(dd>0?dd+' more done':dd<0?(-dd)+' fewer marked done':'no new lectures');if(c.total!==o.total)parts.push('course now has '+c.total+' items (was '+o.total+')');
var g=document.createElement('div');g.style.cssText='font-weight:600;color:'+(dd>0?'#30d158':dd<0?'#ff9f0a':'#a1a1a6');g.textContent=parts.join(' · ');row.appendChild(g);}
pr.appendChild(row);});
if(now.length>1){var all=document.createElement('div');all.style.cssText='margin-top:6px;padding-top:6px;border-top:1px solid #3a3a3c';var od=pc(nk,nu)-pc(ok,ou);all.textContent='All '+now.length+' courses: '+f1(pc(tk,tu))+'%'+(cmp?(Math.abs(od)>=0.05?' ('+arrow(od)+')':' (no change)'):'');pr.appendChild(all);}
if(!base){var fn=document.createElement('div');fn.style.cssText='margin-top:6px;color:#a1a1a6';fn.textContent='Saved as your starting point. Next time, this shows how much you moved since now.';pr.appendChild(fn);}
box.appendChild(pr);
var p=document.createElement('div');p.style.cssText='margin:8px 0;color:#a1a1a6';p.textContent='Now open StudyFlow → Courses → Update from Apna College → Paste.';box.appendChild(p);
var BLUE='background:#0a84ff;color:#fff;border:0;border-radius:9px;padding:8px 14px;font-weight:600;margin-right:8px;cursor:pointer;transition:background .15s';
var b=document.createElement('button');b.textContent=copied?'Copy again':'Copy';b.style.cssText=BLUE;box.appendChild(b);
var x=document.createElement('button');x.textContent='Close';x.style.cssText='background:#3a3a3c;color:#fff;border:0;border-radius:9px;padding:8px 14px;cursor:pointer';x.onclick=function(){box.remove();};box.appendChild(x);
var st=document.createElement('div');st.setAttribute('role','status');st.style.cssText='margin-top:8px;font-size:13px;color:#a1a1a6;min-height:1em';box.appendChild(st);
var ta=document.createElement('textarea');ta.value=text;ta.readOnly=true;ta.style.cssText='display:none;width:100%;height:80px;margin-top:8px;font-size:11px';box.appendChild(ta);
var tm=0;function showCopied(manual){copied=true;h.textContent='Copied for StudyFlow ✓';ta.style.display='none';if(!manual){b.textContent='Copy again';return;}b.textContent='Copied ✓';b.style.background='#248a3d';st.style.color='#30d158';st.textContent='Copied at '+new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit',second:'2-digit'})+'. Now paste it in StudyFlow.';clearTimeout(tm);tm=setTimeout(function(){b.textContent='Copy again';b.style.background='#0a84ff';},2000);}
function copyFailed(){b.textContent='Copy';b.style.background='#0a84ff';st.style.color='#ff9f0a';st.textContent='Couldn’t copy automatically. The text below is selected: press Cmd+C (on iPhone: long-press → Copy).';ta.style.display='block';ta.focus();ta.select();}
b.onclick=function(){b.textContent='Copying…';st.textContent='';try{navigator.clipboard.writeText(text).then(function(){showCopied(true);},copyFailed);}catch(e){copyFailed();}};
if(cp&&!copied)cp.then(function(){showCopied(false);},function(){h.textContent='Ready for StudyFlow';st.textContent='Click Copy to put it on your clipboard.';});
},300);
}).catch(function(e){box.textContent='StudyFlow could not read your courses ('+e.message+'). Make sure you are logged in to apnacollege.in.';setTimeout(function(){box.remove();},8000);});
})();`;
  return code;
}

export function bookmarkletURL(courseIds: string[]): string {
  const min = bookmarkletSource(courseIds)
    .split('\n')
    .map((l) => l.trim())
    .join('');
  return 'javascript:' + encodeURIComponent(min);
}
