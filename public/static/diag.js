(function(){
  function box(msg,color){
    try{
      var d=document.getElementById('__diag');
      if(!d){d=document.createElement('div');d.id='__diag';
        d.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;color:#fff;font:12px/1.5 monospace;padding:8px 12px;white-space:pre-wrap;max-height:45%;overflow:auto;background:#b00020';
        (document.body||document.documentElement).appendChild(d);}
      if(color)d.style.background=color;
      d.textContent+=(d.textContent?'\n':'')+msg;
    }catch(e){}
  }
  window.__diag=box;
  window.addEventListener('error',function(e){
    box('❌ ERR: '+(e.message||'')+'\n@ '+(e.filename||'?')+':'+(e.lineno||''));
  });
  window.addEventListener('unhandledrejection',function(e){
    box('❌ REJ: '+(e.reason&&(e.reason.message||e.reason)));
  });
  // 拦截点击，看是否有点击落到元素上
  document.addEventListener('click',function(e){
    var t=e.target;
    box('👆 click -> <'+t.tagName.toLowerCase()+'> class="'+(t.className||'')+'" onclick='+(t.getAttribute&&t.getAttribute('onclick')?'有':'无'));
  },true);

  window.addEventListener('load',function(){
    var o=[];
    o.push('proto='+location.protocol+' w='+window.innerWidth+' 视口='+(document.querySelector('meta[name=viewport]')||{}).content);
    ['openCreateModal','openGenModal','postJson','showToast'].forEach(function(n){o.push(n+'='+(typeof window[n]));});
    var m=document.getElementById('create-modal')||document.getElementById('gen-modal');
    if(m){var cs=getComputedStyle(m);o.push('modal display='+cs.display+' z='+cs.zIndex+' 同hidden='+m.classList.contains('hidden'));}
    // 检查按钮是否被别的元素盖住
    var b=document.querySelector('.btn-primary');
    if(b){var r=b.getBoundingClientRect();o.push('按钮位置 x='+Math.round(r.left)+' y='+Math.round(r.top)+' w='+Math.round(r.width)+' h='+Math.round(r.height));
      var top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      o.push('该点最上层元素='+(top?top.tagName+'.'+top.className:'null'));}
    box('📋 '+o.join('\n   '),'#0a5');
  });
})();
