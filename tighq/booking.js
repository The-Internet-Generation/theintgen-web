// /tighq/booking.js: TigHQ booking sheet, shared by /tighq/ and /tighq/kitchen-studio/.
// Any element with data-book="kitchen|podcast|desk|edit|stream" (or "" for no preset) opens it.
// Talks to /tighq/api/* (Cloudflare Pages Function) -> Supabase + Razorpay Checkout.
// Prices come from the database (tighq_catalog); the server recomputes the total before charging.
(function(){
  document.body.insertAdjacentHTML('beforeend', "<div class=\"bk\" id=\"bk\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"bkTitle\">\n  <div class=\"bk-card\">\n    <div class=\"bk-head\"><h4 id=\"bkTitle\">Book TigHQ<span class=\"dot\">.</span></h4><button class=\"bk-x\" type=\"button\" aria-label=\"Close\">\u2715</button></div>\n    <div class=\"bk-body\" id=\"bkForm\">\n      <div class=\"bk-step\"><div class=\"bk-lbl\">Space</div><div class=\"bk-chips\" id=\"bkSpace\"></div><div class=\"bk-hint\" id=\"bkSpaceHint\"></div></div>\n      <div class=\"bk-step\"><div class=\"bk-lbl\">Date</div><div class=\"bk-dates\" id=\"bkDates\"></div></div>\n      <div class=\"bk-step\"><div class=\"bk-lbl\">How long</div><div class=\"bk-chips\" id=\"bkDur\"></div></div>\n      <div class=\"bk-step\" id=\"bkSetupStep\"><div class=\"bk-lbl\">Setup</div><div id=\"bkSetup\"></div></div>\n      <div class=\"bk-step\"><div class=\"bk-lbl\">Start time</div><div class=\"bk-times\" id=\"bkTimes\"></div><div class=\"bk-hint\" id=\"bkTimeHint\">Open 10 AM \u2013 10 PM.</div></div>\n      <div class=\"bk-step\"><div class=\"bk-lbl\">Your details</div>\n        <label class=\"bk-field\"><span>Name</span><input id=\"bkName\" autocomplete=\"name\" maxlength=\"80\"></label>\n        <label class=\"bk-field\"><span>Phone (WhatsApp)</span><input id=\"bkPhone\" type=\"tel\" autocomplete=\"tel\" inputmode=\"tel\" maxlength=\"15\" placeholder=\"98765 43210\"></label>\n        <label class=\"bk-field\"><span>Email (optional, for the receipt)</span><input id=\"bkEmail\" type=\"email\" autocomplete=\"email\" maxlength=\"120\"></label>\n      </div>\n      <div class=\"bk-step\">\n        <div class=\"bk-sum\" id=\"bkSum\"><div class=\"ln\"><span>Pick a space, date and time</span><span></span></div></div>\n        <button class=\"btn btn-red bk-pay\" id=\"bkPay\" type=\"button\" disabled>PAY &amp; BOOK</button>\n        <div class=\"bk-msg\" id=\"bkMsg\" role=\"alert\"></div>\n      </div>\n    </div>\n    <div class=\"bk-body bk-done\" id=\"bkDone\" hidden></div>\n  </div>\n</div>");
  var API='/tighq/api/', WA='919940237330';
  var $=function(id){return document.getElementById(id)};
  var bk=$('bk'), cat=null, reqNo=0;
  var st={space:null,date:null,minutes:null,start:null,cameras:0,addons:[],slots:[],holdId:null,loading:false};

  function istToday(){ return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()); }
  function addDays(iso,n){ var d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
  function fmtT(min){ var h=Math.floor(min/60), m=min%60; return (h%12||12)+(m?':'+(m<10?'0':'')+m:'')+(h<12?' AM':' PM'); }
  function rs(n){ return '₹'+Math.round(n).toLocaleString('en-IN'); }
  function dayLabel(iso){ var d=new Date(iso+'T00:00:00Z'); return {w:d.toLocaleDateString('en-IN',{weekday:'short',timeZone:'UTC'}), n:d.getUTCDate()+' '+d.toLocaleDateString('en-IN',{month:'short',timeZone:'UTC'})}; }
  function esc(t){ var d=document.createElement('div'); d.textContent=t; return d.innerHTML; }
  function chip(html,on,dis,fn){ var b=document.createElement('button'); b.type='button'; b.className='bk-chip'+(on?' on':''); b.innerHTML=html; b.disabled=!!dis; b.onclick=fn; return b; }
  function msg(html){ var m=$('bkMsg'); m.innerHTML=html||''; m.classList.toggle('show',!!html); }
  function waLink(text){ return 'https://wa.me/'+WA+'?text='+encodeURIComponent(text); }

  function space(){ return cat && cat.spaces.filter(function(s){return s.code===st.space})[0]; }
  function isStudio(){ return st.space==='kitchen'||st.space==='podcast'; }
  function durs(){ return cat ? cat.durations.filter(function(d){return d.space===st.space}) : []; }
  function dur(){ return durs().filter(function(d){return d.minutes===st.minutes})[0]; }
  function rate(item){ return cat.rates.filter(function(r){return r.space===st.space&&r.item===item})[0]; }
  function addonsFor(){ return cat.rates.filter(function(r){return r.space===st.space&&r.kind==='addon'}); }
  function slot(h){ return st.slots.filter(function(s){return s.start_hour===h&&s.minutes===st.minutes})[0]; }
  function priceOf(r,d){ var v=d.per==='hour'?null:r[d.per]; return v!=null?v:r.hour*d.minutes/60; }
  // Mirrors tighq.quote() in the database (display only; the server's figure is what gets charged).
  function quote(d,start){
    if(!d) return null;
    var base=rate(isStudio()?'cam'+st.cameras:'room'), sub=priceOf(base,d);
    st.addons.forEach(function(a){ var r=rate(a); if(r) sub+=priceOf(r,d); });
    var nd=cat.night_discount, disc=(st.space===nd.space && start!=null && start>=nd.from)?Math.round(sub*nd.pct/100):0;
    var amt=sub-disc, gst=Math.round(amt*cat.gst*100)/100;
    return {sub:sub,disc:disc,amt:amt,gst:gst,total:amt+gst};
  }

  function renderSpaces(){
    var w=$('bkSpace'); w.innerHTML='';
    cat.spaces.forEach(function(s){ var n=s.code==='desk'?'6 seats':s.code==='edit'?'3 stations':'';
      w.appendChild(chip(esc(s.name)+(n?'<small>'+n+'</small>':''), st.space===s.code, false, function(){ pickSpace(s.code); }));
    });
    $('bkSpaceHint').textContent = isStudio() ? 'Kitchen and podcast studio share one room, so booking one blocks the other.' : (st.space==='stream'?'10% off bookings that start from 8 PM.':'');
  }
  function pickSpace(code){
    st.space=code; st.start=null; st.cameras=0; st.addons=[];
    var ds=durs(); st.minutes=ds.length?ds[0].minutes:null;
    renderSpaces(); renderSetup(); load();
  }
  function renderDates(){
    var w=$('bkDates'), t=istToday(); w.innerHTML='';
    for(var i=0;i<21;i++){ (function(iso,i){ var l=dayLabel(iso);
      w.appendChild(chip((i===0?'Today':i===1?'Tmrw':l.w)+'<small>'+l.n+'</small>', st.date===iso, false, function(){ st.date=iso; st.start=null; renderDates(); load(); }));
    })(addDays(t,i),i); }
  }
  function renderDurs(){
    var w=$('bkDur'); w.innerHTML='';
    if(!st.space){ return; }
    durs().forEach(function(d){ var q=quote(d,null);
      w.appendChild(chip(esc(d.label.split(' · ')[0])+'<small>'+(d.label.indexOf(' · ')>0?esc(d.label.split(' · ')[1])+' · ':'')+rs(q.sub)+'</small>', st.minutes===d.minutes, false, function(){ st.minutes=d.minutes; if(st.start!=null&&!slot(st.start)) st.start=null; renderDurs(); renderTimes(); }));
    });
  }
  function renderSetup(){
    var step=$('bkSetupStep'), w=$('bkSetup'); w.innerHTML='';
    var adds=st.space?addonsFor():[];
    step.hidden=!(st.space && (isStudio()||adds.length)); if(step.hidden) return;
    if(isStudio()){
      var s1=document.createElement('div'); s1.className='bk-sub'; s1.textContent='Cameras (studio cameras stay on site)'; w.appendChild(s1);
      var c=document.createElement('div'); c.className='bk-chips';
      [0,1,2,3].forEach(function(n){ c.appendChild(chip(n?n+' camera'+(n>1?'s':''):'No camera', st.cameras===n, false, function(){ st.cameras=n; renderSetup(); renderDurs(); summary(); })); });
      w.appendChild(c);
    }
    if(adds.length){
      var s2=document.createElement('div'); s2.className='bk-sub'; s2.textContent= isStudio()?'Crew (optional)':'Add-ons (optional)'; w.appendChild(s2);
      var a=document.createElement('div'); a.className='bk-chips';
      adds.forEach(function(r){ var on=st.addons.indexOf(r.item)>=0;
        a.appendChild(chip(esc(r.label)+'<small>+'+rs(r.hour)+'/hr'+(r.half?' · '+rs(r.half)+' half':'')+'</small>', on, false, function(){
          if(on) st.addons=st.addons.filter(function(x){return x!==r.item});
          else { if(r.grp) st.addons=st.addons.filter(function(x){ var o=rate(x); return !(o&&o.grp===r.grp); }); st.addons.push(r.item); }
          renderSetup(); renderDurs(); summary();
        }));
      });
      w.appendChild(a);
    }
  }
  function renderTimes(){
    var w=$('bkTimes'); w.innerHTML='';
    if(!st.space){ $('bkTimeHint').textContent='Pick a space first.'; return summary(); }
    var list=st.slots.filter(function(s){return s.minutes===st.minutes});
    if(!list.length){ $('bkTimeHint').textContent= st.loading?'Checking availability…':'No start times left for this length on this day. Try another date or a shorter booking.'; return summary(); }
    var multi=st.space==='desk'||st.space==='edit';
    list.forEach(function(s){
      var sub = s.free_units===0 ? 'full' : (multi ? s.free_units+' free' : 'to '+fmtT(s.start_hour*60+s.minutes));
      w.appendChild(chip(fmtT(s.start_hour*60)+'<small>'+sub+'</small>', st.start===s.start_hour, s.free_units===0, function(){ st.start=s.start_hour; renderTimes(); }));
    });
    $('bkTimeHint').textContent='Open 10 AM – 10 PM. Times in IST.';
    summary();
  }
  function setupText(){
    var p=[]; if(isStudio()) p.push(st.cameras?st.cameras+' camera'+(st.cameras>1?'s':''):'no camera');
    st.addons.forEach(function(a){ var r=rate(a); if(r) p.push(r.label); }); return p.join(', ');
  }
  function summary(){
    var d=dur(), s=st.space&&st.start!=null&&slot(st.start), box=$('bkSum');
    if(!s||!d){ box.innerHTML='<div class="ln"><span>Pick a space, date and time</span><span></span></div>'; $('bkPay').disabled=true; $('bkPay').textContent='PAY & BOOK'; return; }
    var q=quote(d,st.start), l=dayLabel(st.date), su=setupText();
    box.innerHTML='<div class="ln"><span>'+esc(space().name)+' · '+l.w+' '+l.n+', '+fmtT(st.start*60)+'–'+fmtT(st.start*60+d.minutes)+(su?'<br><small>'+esc(su)+'</small>':'')+'</span><span>'+rs(q.sub)+'</span></div>'+
      (q.disc?'<div class="ln"><span>Night discount 10%</span><span>−'+rs(q.disc)+'</span></div>':'')+
      '<div class="ln"><span>GST 18%</span><span>'+rs(q.gst)+'</span></div>'+
      '<div class="ln tot"><span>Total</span><span>'+rs(q.total)+'</span></div>';
    $('bkPay').disabled=false; $('bkPay').textContent='PAY '+rs(q.total)+' & BOOK';
  }
  function load(){
    renderDurs(); renderTimes();
    if(!st.space||!st.date) return;
    var my=++reqNo; st.loading=true; st.slots=[]; renderTimes();
    fetch(API+'availability?space='+st.space+'&date='+st.date).then(function(r){return r.json()}).then(function(d){
      if(my!==reqNo) return; st.loading=false; st.slots=d.slots||[];
      if(st.start!=null && (!slot(st.start)||slot(st.start).free_units===0)) st.start=null;
      renderDurs(); renderTimes();
    }).catch(function(){ if(my!==reqNo) return; st.loading=false; msg('Couldn\'t load availability. Check your connection and try again.'); renderTimes(); });
  }

  function loadRzp(){ return new Promise(function(res,rej){ if(window.Razorpay) return res();
    var s=document.createElement('script'); s.src='https://checkout.razorpay.com/v1/checkout.js'; s.onload=res; s.onerror=rej; document.head.appendChild(s); }); }
  function post(path,body){ return fetch(API+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){ return r.json().then(function(d){ d._status=r.status; return d; }); }); }

  function pay(){
    msg(''); var name=$('bkName').value.trim(), phone=$('bkPhone').value.replace(/[^\d+]/g,''), email=$('bkEmail').value.trim();
    if(name.length<2){ $('bkName').focus(); return msg('Add your name.'); }
    if(!/^\+?\d{10,13}$/.test(phone)){ $('bkPhone').focus(); return msg('Add a valid 10-digit phone number.'); }
    var d=dur(), btn=$('bkPay'), l=dayLabel(st.date), su=setupText();
    var human=space().name+' on '+l.w+' '+l.n+', '+fmtT(st.start*60)+'–'+fmtT(st.start*60+d.minutes)+(su?' ('+su+')':'');
    btn.disabled=true; btn.textContent='HOLDING YOUR SLOT…';
    post('hold',{space:st.space,date:st.date,start:st.start,minutes:st.minutes,cameras:isStudio()?st.cameras:0,addons:st.addons,name:name,phone:phone,email:email}).then(function(h){
      if(h._status===503 && h.error==='PAYMENTS_OFF'){ summary(); return msg('Online payment is being set up. <a target="_blank" rel="noopener" href="'+waLink('Hi! I\'d like to book the '+human+'. Name: '+name)+'">Send this booking on WhatsApp</a> and we\'ll confirm it.'); }
      if(!h.razorpay){ summary(); if(h.error==='SLOT_TAKEN') load(); return msg(esc(h.message||'Something went wrong. Please try again.')); }
      st.holdId=h.booking_id;
      return loadRzp().then(function(){
        var paid=false;
        var rz=new Razorpay({
          key:h.razorpay.key_id, order_id:h.razorpay.order_id, amount:h.razorpay.amount, currency:h.razorpay.currency,
          name:'TigHQ', description:human.slice(0,250), prefill:{name:name,contact:phone,email:email}, theme:{color:'#C62717'},
          handler:function(resp){ paid=true; btn.textContent='CONFIRMING…';
            post('verify',resp).then(function(v){ if(v.booking) done(v.booking,name); else { msg(esc(v.message||'Payment received, but we couldn\'t confirm it. We\'ll call you shortly.')); summary(); } })
              .catch(function(){ msg('Payment received. Confirmation is taking a moment. We\'ll WhatsApp you.'); });
          },
          modal:{ ondismiss:function(){ if(paid) return; post('release',{booking_id:st.holdId}); st.holdId=null; summary(); msg('Payment cancelled. Your slot was released.'); load(); } }
        });
        rz.on('payment.failed',function(r){ msg(esc((r.error&&r.error.description)||'Payment failed.')+' You can retry in the payment window.'); });
        rz.open();
      });
    }).catch(function(){ summary(); msg('Couldn\'t reach the server. Please try again.'); });
  }

  function done(b,name){
    var s=new Date(b.starts_at), e=new Date(b.ends_at), o={timeZone:'Asia/Kolkata'};
    var when=s.toLocaleDateString('en-IN',Object.assign({weekday:'short',day:'numeric',month:'short'},o))+', '+s.toLocaleTimeString('en-IN',Object.assign({hour:'numeric',minute:'2-digit'},o))+' – '+e.toLocaleTimeString('en-IN',Object.assign({hour:'numeric',minute:'2-digit'},o));
    var what=b.space_name+(st.space==='desk'||st.space==='edit'?' ('+b.unit_label+')':''), ref=String(b.booking_id).slice(0,8).toUpperCase();
    $('bkForm').hidden=true; var d=$('bkDone'); d.hidden=false;
    d.innerHTML='<div class="big">✓</div><h5>You\'re booked, '+esc(name.split(' ')[0])+'.</h5><p class="lead" style="font-size:15px">See you at 27 Soundarajan Street, T. Nagar.</p>'+
      '<dl><dt>Space</dt><dd>'+esc(what)+'</dd><dt>When</dt><dd>'+esc(when)+'</dd><dt>Paid</dt><dd>₹'+Math.round(b.total_paise/100).toLocaleString('en-IN')+' incl. GST</dd><dt>Ref</dt><dd>'+esc(ref)+'</dd></dl>'+
      '<a class="btn btn-ghost" target="_blank" rel="noopener" href="'+waLink('Hi! I just booked '+what+' for '+when+'. Ref '+ref)+'">MESSAGE US ON WHATSAPP</a>';
  }

  function open(code){
    msg(''); $('bkForm').hidden=false; $('bkDone').hidden=true;
    bk.classList.add('open'); document.body.style.overflow='hidden';
    setTimeout(function(){ bk.querySelector('.bk-x').focus(); },30);
    var go=function(){ st.date=st.date||istToday(); renderDates(); if(code&&cat.spaces.some(function(s){return s.code===code})) pickSpace(code); else { st.space=null; renderSpaces(); renderSetup(); load(); } };
    if(cat) return go();
    $('bkTimeHint').textContent='Loading prices…';
    fetch(API+'catalog').then(function(r){return r.json()}).then(function(c){ if(!c.spaces) throw 0; cat=c; go(); })
      .catch(function(){ msg('Couldn\'t load prices. <a target="_blank" rel="noopener" href="'+waLink('Hi! I\'d like to book a space at TigHQ.')+'">Book on WhatsApp instead</a>.'); });
  }
  function close(){ bk.classList.remove('open'); document.body.style.overflow=''; }
  bk.querySelector('.bk-x').onclick=close;
  bk.addEventListener('click',function(e){ if(e.target===bk) close(); });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape'&&bk.classList.contains('open')) close(); });
  $('bkPay').onclick=pay;
  document.querySelectorAll('[data-book]').forEach(function(b){ b.addEventListener('click',function(e){ e.preventDefault(); open(b.getAttribute('data-book')); }); });
  if(location.hash==='#book') open('');
})();
