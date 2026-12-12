(function(){'use strict';
var $=function(id){return document.getElementById(id);};
$('login').onsubmit=async function(e){
  e.preventDefault();var b=$('submit');if(b.disabled)return;b.disabled=true;$('status').textContent='正在验证…';
  try{
    var r=await fetch('/api/playground/admin-entry/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('name').value,password:$('password').value,playerPassword:$('player').value}),cache:'no-store'});
    var d=await r.json();if(!r.ok||!d.success)throw Error(d.message||'登录失败');
    sessionStorage.setItem('playground_admin_access',d.capability);localStorage.setItem('playground_token',d.token);localStorage.setItem('playground_user',JSON.stringify(d.user));location.replace('../');
  }catch(err){$('status').textContent=err.message||'登录失败';b.disabled=false;}
};
})();
