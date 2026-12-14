/* Rider self-dispatch and explicit, foreground GPS sharing. */
(() => {
  'use strict';
  const cleanAddress = value => String(value || '').replace(/^.*? — /,'').trim();
  function directions(destination) {
    const place=String(destination || '').trim();
    if (!place) return '';
    const address=/\bSurigao del Norte\b/i.test(place)||/^-?[\d.]+,-?[\d.]+$/.test(place)
      ? place : place + (/\bAlegria\b/i.test(place)?'':', Alegria') + ', Surigao del Norte';
    return 'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(address);
  }
  const peso=new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'});
  const orderTime=new Intl.DateTimeFormat('en-PH',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Manila'});
  const phaseLabel={confirmed:'Store confirmed',preparing:'Preparing',ready:'Ready at the store'};
  const safePhone=value=>String(value||'').replace(/[^+0-9]/g,'');

  const reportReasons={
    customer_unreachable:'Customer unreachable',wrong_address:'Wrong address',
    store_delay:'Store delay',vehicle_issue:'Vehicle issue',other:'Other'
  };
  const historyDate=new Intl.DateTimeFormat('en-PH',{
    dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'
  });
  const PHOTO_CACHE_KEY='papalita.rider.photos.v1';
  async function compressPhoto(file) {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>12*1024*1024) {
      throw Error('Choose a JPEG, PNG or WebP photo under 12 MB.');
    }
    const image=await createImageBitmap(file);
    try {
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,960/Math.max(image.width,image.height));
      canvas.width=Math.max(1,Math.round(image.width*scale));
      canvas.height=Math.max(1,Math.round(image.height*scale));
      const ctx=canvas.getContext('2d',{alpha:false});
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      for (const quality of [.75,.55,.35]) {
        const encoded=canvas.toDataURL('image/jpeg',quality).split(',')[1];
        if (encoded && encoded.length<=340000) return encoded;
      }
      throw Error('The photo is too large. Choose a smaller photo.');
    } finally { image.close(); }
  }

  function mount(workspace, db, isCurrent, escape, modal) {
    const list=workspace.querySelector('[data-live-jobs]');
    const navigation=workspace.querySelector('.pr-nav');
    const title=workspace.querySelector('#pr-delivery-title');
    const summary=workspace.querySelector('[data-view-summary]');
    const deliveriesPage=workspace.querySelector('[data-deliveries-page]');
    const historyPage=workspace.querySelector('[data-rider-history]');
    const accountPage=workspace.querySelector('[data-rider-account]');
    const pageTitles={available:'Available',my:'My Deliveries',earnings:'Earnings',account:'Account'};
    const info=workspace.querySelector('[data-live-info]');
    const loadStatus=workspace.querySelector('[data-live-load-status]');
    const refreshButton=workspace.querySelector('[data-live-refresh]');
    const skipped=new Set();
    const availability=workspace.querySelector('[data-rider-availability]');
    const dashMapNode=workspace.querySelector('[data-dashboard-map]');
    const dashMapNote=workspace.querySelector('[data-dashboard-map-note]');
    const dashMapMeta=workspace.querySelector('[data-dashboard-map-meta]');
    const dashGpsBtn=workspace.querySelector('[data-dashboard-gps]');
    const dashRouteBtn=workspace.querySelector('[data-dashboard-route]');
    let online=null, savingAvailability=false, mapDialog=null, tripDialog=null, loadingHistory=false;
    let tripEnabled=false, tripUnavailable=false, checkingTrip=false, firstMap=true;
    let dispatch=null, acceptedTripId='';
    let offers=[], rows=[], view='', selectedId='', selectedOfferId='', key='';
    let share=null, requesting=false, refreshing=false, mounted=true, savingOrder=null, jobsRevision=0;
    let completedId='', confirmedAction=null, photoRevision=0;
    let dashOfferPins=null, dashLoadingOfferId='', dashGpsWatch=null, dashRouting=false;
    const photoDrafts=new Map();
    const savedPhotos=(()=>{try{return JSON.parse(sessionStorage.getItem(PHOTO_CACHE_KEY)||'{}');}catch{return {};}})();
    const saveSentPhoto=(orderId,kind,base64)=>{
      if(!savedPhotos[orderId])savedPhotos[orderId]={};
      savedPhotos[orderId][kind]=base64;
      try{sessionStorage.setItem(PHOTO_CACHE_KEY,JSON.stringify(savedPhotos));}catch{}
    };
    const getPhotoDraft=(orderId,kind)=>{
      const byOrder=photoDrafts.get(orderId);
      return byOrder?.[kind]||null;
    };
    const setPhotoDraft=(orderId,kind,patch)=>{
      let byOrder=photoDrafts.get(orderId);
      if(!byOrder){byOrder={};photoDrafts.set(orderId,byOrder);}
      byOrder[kind]={...(byOrder[kind]||{}),...patch};
      photoRevision++;
    };
    const dashboardMap=dashMapNode&&window.PapalitaRiderTripMap?.create
      ? window.PapalitaRiderTripMap.create(dashMapNode,dashMapNote) : null;
    const alive=()=>mounted && workspace.isConnected && isCurrent();
    const tell=message=>{if(info.textContent!==message)info.textContent=message;};
    const rpc=async(name,args)=>{
      const {data,error}=await db.rpc(name,args);
      if (error) throw Object.assign(Error(error.message || 'Could not connect.'), {code:error.code});
      return data;
    };
    const actionButton=(order,action,label,{style='p',disabled=false}={})=>
      `<button type="button" class="btn ${style}" data-delivery-action="${action}" data-order-id="${escape(order.id)}"
        ${disabled||savingOrder?'disabled':''}>${savingOrder===order.id?'Saving…':label}</button>`;
    const orderRef=order=>'Order #'+escape(String(order.id).slice(0,8));
    const statusLabel=order=>phaseLabel[order.status]||'Awaiting pickup';
    const dropArea=order=>[order.delivery_pricing?.area,order.delivery_pricing?.barangay||order.barangay,'Alegria']
      .filter(Boolean).join(', ');
    const payoutAmount=order=>{
      const q=order.delivery_pricing;
      if(Number.isFinite(q?.total_centavos))return peso.format(q.total_centavos/100);
      if(order.delivery_fee!=null&&Number.isFinite(Number(order.delivery_fee)))return peso.format(Number(order.delivery_fee));
      return 'Rate pending';
    };
    function deliveryPayout(order) {
      const q=order.delivery_pricing;
      if (!q) return order.delivery_fee == null ? '' :
        `<p class="pr-cod">Delivery payout · ${peso.format(Number(order.delivery_fee))}</p>`;
      const money=cents=>peso.format(cents/100);
      const source=q.source==='fixed_area'?'Verified fixed area rate':(q.road_m/1000).toFixed(2)+' km by road';
      return `<div class="pr-payout">
        <strong>Delivery payout · ${money(q.total_centavos)}</strong>
        <span>${source} · Base ${money(q.base_centavos)}${q.interior_centavos?' + '+money(q.interior_centavos)+' interior top-up':''}${q.terrain_centavos?' + '+money(q.terrain_centavos)+' upland surcharge':''}</span>
      </div>`;
    }
    function offerCard(order) {
      const q=order.delivery_pricing;
      const money=cents=>peso.format(cents/100);
      const roadMeters=q?.road_m;
      const eta=Number.isFinite(roadMeters)&&roadMeters>0?Math.max(1,Math.ceil(roadMeters*60/25000)):null;
      const routeSub=q
        ? (q.source==='fixed_area'?'Fixed area rate':(roadMeters/1000).toFixed(1)+' km road'+(eta?' · ~'+eta+' min ride':''))
        : 'Alegria delivery zone';
      const breakdown=q
        ? `Base ${money(q.base_centavos)}${q.interior_centavos?' + '+money(q.interior_centavos)+' interior':''}${q.terrain_centavos?' + '+money(q.terrain_centavos)+' upland':''}`
        : '';
      const codText=order.cod_due!=null&&Number.isFinite(Number(order.cod_due))
        ? `Collect ${peso.format(Number(order.cod_due))} COD` : '';
      return `<article class="pr-trip pr-offer-card">
        <header class="pr-offer-head">
          <span class="pr-offer-ref">${orderRef(order)}</span>
          <span class="pr-offer-meta">${escape(statusLabel(order))}</span>
        </header>
        <div class="pr-offer-payout">
          <div>
            <span class="pr-offer-payout-label">Delivery payout</span>
            <strong class="pr-offer-payout-amount">${payoutAmount(order)}</strong>
          </div>
          <div class="pr-offer-payout-sub">
            <strong>${escape(routeSub)}</strong>
            ${breakdown?`<span>${escape(breakdown)}</span>`:''}
            ${codText?`<span>${escape(codText)}</span>`:''}
          </div>
        </div>
        <div class="pr-offer-stops">
          <div class="pr-offer-stop">
            <span class="pr-offer-stop-kicker">Pick up at store</span>
            <strong class="pr-offer-stop-title">${escape(order.store||'Store')}</strong>
            ${order.store_address?`<span class="pr-offer-stop-sub">${escape(order.store_address)}</span>`:''}
          </div>
          <div class="pr-offer-stop is-drop">
            <span class="pr-offer-stop-kicker">Customer order area</span>
            <strong class="pr-offer-stop-title">${escape(dropArea(order))}</strong>
            <span class="pr-offer-stop-sub">Exact pin &amp; contact unlock after accepting</span>
          </div>
        </div>
        ${order.items?.length?`<details class="pr-order-items"><summary>${order.items.length} ${order.items.length===1?'item':'items'} in order</summary>
          <ul>${order.items.map(i=>`<li>${escape(i.qty)} × ${escape(i.name||'Item')}</li>`).join('')}</ul>
        </details>`:''}
        <div class="pr-offer-actions">
          ${actionButton(order,'skip','Skip',{style:'s'})}
          ${actionButton(order,tripEnabled?'offer':'claim',tripEnabled?'View offer':'Accept delivery')}
        </div>
      </article>`;
    }
    function offerQueue(visible, activeOffer) {
      if (visible.length<=1) return '';
      return `<section class="pr-offer-queue" aria-label="More available deliveries">
        <div class="pr-offer-queue-head">
          <span>Available queue</span>
          <span>${visible.length} orders</span>
        </div>
        <div class="pr-offer-queue-list">
          ${visible.map(item=>`<button type="button" class="pr-offer-queue-item" data-delivery-action="select-offer" data-order-id="${escape(item.id)}" aria-current="${item.id===activeOffer.id?'true':'false'}">
            <span class="pr-offer-queue-main">
              <strong>${escape(item.store||'Store')}</strong>
              <span>${escape(dropArea(item))} · ${escape(statusLabel(item))}</span>
            </span>
            <span class="pr-offer-queue-pay">${payoutAmount(item)}</span>
          </button>`).join('')}
        </div>
      </section>`;
    }
    function photoSlotMarkup(order, kind, heading, desc, hasServerPhoto) {
      const draft=getPhotoDraft(order.id,kind)||{};
      const cached=savedPhotos[order.id]?.[kind]||'';
      const preview=draft.base64||cached;
      const sent=Boolean(hasServerPhoto||cached);
      const stateClass=draft.error?'is-error':(sent&&!draft.base64?'is-sent':'');
      const stateText=draft.loading?'Preparing photo…'
        :draft.sending?'Sending…'
        :draft.error?draft.error
        :draft.base64?'Ready to send'
        :sent?'Photo sent'
        :(draft.status||'No photo yet');
      const sendLabel=kind==='store'?'Send store photo':'Send house photo';
      return `<div class="pr-photo-slot">
        <div class="pr-photo-slot-top">
          <strong>${heading}</strong>
          <span class="pr-photo-slot-state ${stateClass}">${escape(stateText)}</span>
        </div>
        <span class="pr-photo-slot-desc">${desc}</span>
        ${preview?`<img class="pr-photo-thumb" src="data:image/jpeg;base64,${preview}" alt="${escape(heading)} preview">`:''}
        <div class="pr-photo-controls">
          <label class="pr-photo-picker">
            <span>${draft.base64?'Retake':'Take / choose photo'}</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-photo-input="${kind}" data-order-id="${escape(order.id)}" ${draft.loading||draft.sending?'disabled':''}>
          </label>
          ${draft.base64?`<button type="button" class="btn p pr-photo-send" data-delivery-action="send-photo" data-order-id="${escape(order.id)}" data-photo-kind="${kind}" ${draft.sending||draft.loading?'disabled':''}>${draft.sending?'Sending…':sendLabel}</button>`:''}
          ${draft.base64?`<button type="button" class="btn s" data-delivery-action="clear-photo" data-order-id="${escape(order.id)}" data-photo-kind="${kind}" ${draft.sending?'disabled':''}>Remove</button>`:''}
        </div>
      </div>`;
    }
    function photoProofSection(order) {
      if (!order.rider_accepted_at) return '';
      return `<section class="pr-photo-proof" aria-label="Delivery photo proof">
        <div class="pr-photo-proof-head">
          <h3>Delivery Photos</h3>
          <span>Send arrival proof</span>
        </div>
        <div class="pr-photo-grid">
          ${photoSlotMarkup(order,'store','At store / order','Photo when arriving at store or picking up the order',order.trip_pickup_photo)}
          ${photoSlotMarkup(order,'house','At customer house','Photo when arriving at the house or handing over order',order.trip_proof)}
        </div>
      </section>`;
    }
    function assignedCard(order) {
      const accepted=!!order.rider_accepted_at, pickedUp=!!order.rider_picked_up_at;
      const handedOff=order.status==='out_for_delivery';
      const storePhone=safePhone(order.store_phone), phone=safePhone(order.phone);
      const customer=escape(order.customer||'Name unavailable');
      const cod=order.cod_due!=null&&Number.isFinite(Number(order.cod_due))
        ? `<p class="pr-cod">Collect cash · ${peso.format(Number(order.cod_due))} (COD)</p>` : '';
      const time=order.created_at&&Number.isFinite(Date.parse(order.created_at))
        ? ' · '+orderTime.format(new Date(order.created_at)) : '';
      const sharing=share?.id===order.id;
      const phase=pickedUp?'On the way':accepted?'At the store':'Assigned to you';
      const primary=tripEnabled?actionButton(order,'trip','Open trip'):pickedUp?actionButton(order,'deliver','Mark delivered',{style:'s',disabled:!handedOff})
        :accepted?actionButton(order,'pickup','Picked up & start delivery',{disabled:!handedOff})
        :actionButton(order,'accept','Accept assignment');
      return `<article class="pr-trip">
        <header class="pr-trip-header pr-active-header">
          <h2>Delivery #${escape(String(order.id).slice(0,8))}</h2>
          <span class="pr-step">${phase}</span>
        </header>
        <dl class="pr-trip-details pr-route-stops">
          <div><dt>Pickup</dt><dd>${escape(order.store||'Store')}</dd>
            <span class="pr-order-sub">${escape(order.store_address||'')}${time}</span></div>
          ${accepted?`<div><dt>Drop-off</dt><dd class="pr-customer-name">${customer}</dd>
            <span class="pr-order-sub">${escape(cleanAddress(order.address)||'Drop-off address unavailable')}</span>
            ${phone?`<p class="pr-order-sub">${escape(phone)}</p>`:''}
          </div>`:''}
        </dl>
        ${!pickedUp&&order.items?.length?`<details class="pr-order-items"><summary>Order items</summary>
          <ul>${order.items.map(i=>`<li>${escape(i.qty)} × ${escape(i.name||'Item')}</li>`).join('')}</ul>
        </details>`:''}
        ${deliveryPayout(order)}
        ${cod}
        ${accepted&&!handedOff&&!pickedUp?'<p class="pr-status-note">Wait for the store to select <b>Hand to Rider</b>.</p>':''}
        ${photoProofSection(order)}
        <div class="pr-trip-actions pr-delivery-actions">
          ${accepted?actionButton(order,'map','Navigate',{style:tripEnabled?'s':pickedUp?'p':'s'}):''}
          ${primary}
        </div>
        <div class="pr-trip-tools">
          ${accepted?actionButton(order,'report','Report a problem',{style:'s'}):''}
          ${!pickedUp&&storePhone?`<a class="btn s" href="tel:${storePhone}">Call store</a>`:''}
          ${pickedUp&&phone?`<a class="btn s" href="sms:${phone}">Message customer</a><a class="btn s" href="tel:${phone}">Call customer</a>`:''}
          ${pickedUp&&!tripEnabled?(sharing?actionButton(order,'stop','Stop sharing GPS',{style:'s'}):
            actionButton(order,'gps',requesting?'Starting GPS…':'Share live GPS',{style:'s',disabled:requesting||!!share||!handedOff})):''}
          ${['confirmed','preparing','ready'].includes(order.status)?actionButton(order,'release','Release job',{style:'s'}):''}
        </div>
      </article>`;
    }
    function syncDashboardMap(page, visible, active) {
      if (!dashboardMap) return;
      if (page === 'available') {
        const offer = online === false ? null : (visible.find(o => o.id === selectedOfferId) || visible[0]);
        if (!offer) {
          dashLoadingOfferId = '';
          dashOfferPins = null;
          dashboardMap.show(null);
          if (dashMapMeta) dashMapMeta.textContent = online === false ? 'Offline · Alegria' : 'Alegria, Surigao del Norte';
          if (dashRouteBtn) dashRouteBtn.disabled = true;
          return;
        }
        const merged = dashOfferPins?.id === offer.id ? { ...dashOfferPins, ...offer } : offer;
        dashboardMap.show(merged, 'dispatch');
        if (dashMapMeta) dashMapMeta.textContent = `${offer.store || 'Store'} → ${dropArea(offer)}`;
        if (dashRouteBtn) dashRouteBtn.disabled = dashRouting;
        if (tripEnabled && dashLoadingOfferId !== offer.id) {
          dashLoadingOfferId = offer.id;
          void rpc('papalita_rider_trip_offers').then(items => {
            if (!alive() || !Array.isArray(items)) return;
            dashOfferPins = items.find(item => item.id === offer.id) || null;
            if (dashOfferPins) {
              const latestVisible = offers.filter(o => !skipped.has(o.id));
              const latestOffer = latestVisible.find(o => o.id === selectedOfferId) || latestVisible[0];
              if (view === 'available' && latestOffer?.id === offer.id) {
                dashboardMap.show({ ...dashOfferPins, ...latestOffer }, 'dispatch');
                if (dashRouteBtn) dashRouteBtn.disabled = dashRouting;
              }
            }
          }).catch(() => {});
        }
      } else if (page === 'my') {
        if (!active) {
          dashboardMap.show(null);
          if (dashMapMeta) dashMapMeta.textContent = 'Alegria, Surigao del Norte';
          if (dashRouteBtn) dashRouteBtn.disabled = true;
          return;
        }
        const phaseName = active.rider_picked_up_at ? 'transit' : active.rider_accepted_at ? 'pickup' : 'offer';
        dashboardMap.show(active, phaseName);
        if (dashMapMeta) dashMapMeta.textContent = phaseName === 'transit'
          ? `${active.store || 'Store'} → ${active.customer || cleanAddress(active.address) || 'Customer'}`
          : `${active.store || 'Store'} → ${dropArea(active)}`;
        if (dashRouteBtn) dashRouteBtn.disabled = dashRouting;
      }
    }

    function paint() {
      const fingerprint=JSON.stringify([offers,rows,view,selectedId,selectedOfferId,[...skipped],share?.id,requesting,savingOrder,completedId,online,savingAvailability,tripEnabled,photoRevision]);
      if(key===fingerprint)return;
      key=fingerprint;
      const focused=workspace.contains(document.activeElement)?document.activeElement.dataset.deliveryAction:null;
      const visible=offers.filter(order=>!skipped.has(order.id));
      const activeOffer=visible.find(order=>order.id===selectedOfferId)||visible[0];
      const active=rows.find(order=>order.id===selectedId)||rows[0];
      const page=view||'available';
      const isDeliveries=page==='available'||page==='my';
      title.textContent=pageTitles[page];
      summary.hidden=!isDeliveries||online===null;
      const count=page==='available'?visible.length:rows.length;
      summary.textContent=count+' '+(page==='available'?'available':'active')+' '+(count===1?'delivery':'deliveries');
      deliveriesPage.hidden=!isDeliveries;
      historyPage.hidden=page!=='earnings';
      accountPage.hidden=page!=='account';
      refreshButton.hidden=page==='account';
      navigation.querySelectorAll('button').forEach(button=>{
        if(button.dataset.deliveryAction===page)button.setAttribute('aria-current','page');
        else button.removeAttribute('aria-current');
      });
      availability.hidden=online===null;
      availability.checked=online===true;
      availability.disabled=savingAvailability||!!savingOrder;
      workspace.querySelector('[data-rider-availability-label]').textContent=online?'Online':'Offline';
      if(!isDeliveries||online===null)return;
      syncDashboardMap(page,visible,active);
      if(view==='available') {
        list.innerHTML=online===false
          ? `<section class="pr-no-deliveries pr-empty-card">
              <h2>You’re offline</h2>
              <p>Go online to receive incoming store orders around Alegria. Your accepted deliveries stay available in My Deliveries.</p>
              <div class="pr-empty-actions">
                <button type="button" class="btn p" data-delivery-action="go-online" ${savingAvailability?'disabled':''}>${savingAvailability?'Going online…':'Go online'}</button>
              </div>
            </section>`
          : activeOffer ? offerCard(activeOffer)+offerQueue(visible,activeOffer)
          : `<section class="pr-no-deliveries pr-empty-card">
              <h2>No available deliveries</h2>
              <p>Confirmed store orders around Alegria appear here automatically with store and customer drop-off areas.</p>
              <div class="pr-empty-actions">
                <button type="button" class="btn s" data-delivery-action="refresh-jobs">Refresh jobs</button>
                ${offers.length?'<button type="button" class="btn s" data-delivery-action="unskip">Show skipped jobs</button>':''}
                ${tripEnabled?'<button type="button" class="btn s" data-delivery-action="dispatch">Open full map</button>':''}
              </div>
            </section>`;
      } else if(active){
        const index=rows.indexOf(active);
        list.innerHTML=assignedCard(active)+(rows.length>1?`<div class="pr-jobs-nav">
          <button type="button" class="btn s" data-delivery-action="previous" data-order-id="${escape(rows[index-1]?.id||'')}" ${index===0?'disabled':''}>Previous</button>
          <span>${index+1} of ${rows.length}</span>
          <button type="button" class="btn s" data-delivery-action="next" data-order-id="${escape(rows[index+1]?.id||'')}" ${index===rows.length-1?'disabled':''}>Next</button></div>`:'');
      } else {
        list.innerHTML=`<section class="pr-no-deliveries pr-empty-card"><h2>${completedId?'Delivered':'No assigned deliveries'}</h2>
          <p>${completedId?'The customer’s order status is now Delivered.':'Accept a delivery from the Available tab.'}</p>
          <div class="pr-empty-actions"><button type="button" class="btn s" data-delivery-action="available">View available deliveries</button></div></section>`;
      }
      if(focused)Array.from(workspace.querySelectorAll('[data-delivery-action]'))
        .find(button=>button.dataset.deliveryAction===focused&&!button.disabled)?.focus({preventScroll:true});
    }
    async function end(message) {
      const session=share;
      if(!session)return;
      share=null;
      clearInterval(session.timer);
      if(alive()){tell(message||'GPS sharing stopped.');paint();}
      try {await rpc('papalita_tracking_share',{p_order_id:session.id,p_share_key:session.token});}
      catch {if(alive())tell('GPS sharing stopped on this phone. The last position expires within a minute.');}
    }
    function sample(session) {
      if (!alive() || share!==session || session.busy || document.hidden) return;
      session.busy=true;
      navigator.geolocation.getCurrentPosition(async position=>{
        try {
          if (!alive() || share!==session || document.hidden) return;
          const {latitude,longitude}=position.coords;
          const saved=await rpc('papalita_tracking_position',{
            p_order_id:session.id,p_share_key:session.token,p_lat:latitude,p_lng:longitude
          });
          if (share!==session || !alive()) return;
          if (!saved) {void end('This delivery is no longer available for GPS sharing.');return;}
          tell(document.hidden?'GPS paused while Papalita is in the background.':'Sharing GPS with this customer.');
        } catch {
          if (share===session && alive()) tell('GPS could not sync. Retrying…');
        } finally {session.busy=false;}
      },error=>{
        session.busy=false;
        if (!alive() || share!==session) return;
        if(error.code===1)void end('Location permission was denied. Allow GPS access, then try again.');
        else tell('Waiting for a GPS fix. Keep the phone where it can receive a signal.');
      },{enableHighAccuracy:true,maximumAge:0,timeout:10000});
    }
    async function start(id) {
      const order=rows.find(o=>o.id===id);
      if (!alive() || share || requesting || order?.status!=='out_for_delivery' ||
          (order.assignment_version&&!order.rider_picked_up_at))return;
      if (!window.isSecureContext || !navigator.geolocation){tell('Open Papalita over HTTPS on a device with GPS.');return;}
      requesting=true;paint();tell('Allow location access when the browser asks.');
      try {
        const token=await rpc('papalita_tracking_share',{p_order_id:id});
        if (!token) throw Error('Could not start GPS sharing.');
        if (!alive() || !rows.some(row=>row.id===id&&row.status==='out_for_delivery'&&
          row.assignment_version===order.assignment_version&&row.rider_picked_up_at)) {
          await rpc('papalita_tracking_share',{p_order_id:id,p_share_key:token});
          return;
        }
        const session={id,token,version:order.assignment_version,busy:false,timer:null};
        share=session;
        sample(session);
        session.timer=setInterval(()=>sample(session),7000);
      } catch(error) {
        if(alive())tell(error.message);
      } finally {
        requesting=false;
        if(alive())paint();
      }
    }
    function openStreetMap(order){
      if(mapDialog?.dialog.open)return;
      const pickedUp=!!order.rider_picked_up_at;
      const coords=pickedUp?[order.drop_lat,order.drop_lng]:[order.store_lat,order.store_lng];
      const place=coords.every(Number.isFinite)?coords.join(',')
        :pickedUp?cleanAddress(order.address):[order.store,order.store_address].filter(Boolean).join(', ');
      const url=directions(place);
      const dialog=modal(pickedUp?'Map to customer':'Map to store',`
        <div class="pr-map-canvas" data-map-canvas aria-label="Street map"></div>
        <p class="pr-status-note" data-map-status role="status">Loading the street map…</p>
        <div class="pr-trip-tools">
          <button type="button" class="btn s" data-map-gps disabled>Show my location</button>
          <button type="button" class="btn p" data-map-route disabled>Show road route</button>
          ${url?`<a class="btn s" href="${escape(url)}" target="_blank" rel="noopener noreferrer">Directions to ${pickedUp?'customer':'store'}</a>`:''}
        </div>
        <p class="pr-map-disclosure">Show road route sends the start and destination coordinates to the routing provider.</p>`);
      mapDialog={dialog,id:order.id,version:order.assignment_version,pickedUp};
      dialog.addEventListener('close',()=>{if(mapDialog?.dialog===dialog)mapDialog=null;},{once:true});
      if(window.PapalitaRiderMap)window.PapalitaRiderMap.mount(dialog,order,pickedUp);
      else dialog.querySelector('[data-map-status]').textContent='Street map is unavailable. Use the directions link.';
    }

    function openTrip(order){
      if(tripDialog?.open||dispatch?.dialog.open)return;
      const dialog=modal('Delivery trip',`
        <div class="pr-trip-map" data-trip-map aria-label="Pickup and drop-off map"></div>
        <p class="pr-trip-map-note" data-trip-map-note role="status"></p>
        <p class="pr-trip-info" data-live-info role="status">Loading trip details…</p>
        <div data-live-jobs></div>`);
      dialog.classList.add('pr-trip-panel');
      const controls=document.createElement('footer');
      controls.className='pr-trip-controls';
      controls.setAttribute('data-trip-controls','');
      controls.hidden=true;
      dialog.append(controls);
      tripDialog=dialog;
      dialog.addEventListener('close',()=>{
        if(tripDialog===dialog)tripDialog=null;
        if(alive())void refresh();
      },{once:true});
      window.PapalitaRiderTrip.open(dialog,db,alive,escape,order);
    }

    function updateDispatch() {
      const panel=dispatch;
      if(!panel?.dialog.open)return;
      const offer=offers.find(order=>order.id===panel.offerId&&!skipped.has(order.id))
        ||offers.find(order=>!skipped.has(order.id));
      const currentId=offer?.id||'';
      if(currentId!==panel.offerId){
        panel.offerId=currentId;
        panel.pins=null;
        panel.loadingId='';
        panel.info.textContent='';
      }
      const current=offer && {...panel.pins,...offer};
      const signature=JSON.stringify([current,online,savingOrder,rows.length]);
      if(signature===panel.signature)return;
      panel.signature=signature;
      const focusedAction=panel.footer.contains(document.activeElement)?document.activeElement.dataset.dispatch:null;
      panel.map.show(current,'dispatch');
      if(!current){
        panel.sheet.innerHTML=`<div class="pr-dispatch-empty"><h3>${online?'No available deliveries':'You’re offline'}</h3>
          <p>${online?'New offers appear here after a store confirms them.':'Open Available to go online and receive new offers.'}</p></div>`;
        panel.footer.innerHTML='<button type="button" class="btn p blk" data-dispatch="back">View deliveries</button>';
        return;
      }
      const q=current.delivery_pricing;
      const roadMeters=q?.road_m;
      const eta=Number.isFinite(roadMeters)&&roadMeters>0?Math.max(1,Math.ceil(roadMeters*60/25000)):null;
      panel.sheet.innerHTML=`<div class="pr-dispatch-offer">
        <div class="pr-trip-pay">${deliveryPayout(current)||'<span>Delivery payout unavailable</span>'}
          <span>${eta?'Estimated drive · '+eta+' min at 25 km/h':'Travel time unavailable'} · ${orderRef(current)}</span></div>
        <div class="pr-trip-stop"><span>P</span><div><small>Pickup</small><h3>${escape(current.store||'Store')}</h3><p>${escape(current.store_address||'')}</p></div></div>
        <div class="pr-trip-stop"><span>D</span><div><small>Drop-off area</small><h3>${escape(dropArea(current))}</h3><p>Exact address available after acceptance.</p></div></div>
      </div>`;
      panel.footer.innerHTML=`<div class="pr-dispatch-actions">
        <button type="button" class="btn s" data-dispatch="skip" ${savingOrder?'disabled':''}>Skip</button>
        <button type="button" class="btn p" data-dispatch="accept" ${savingOrder?'disabled':''}>${savingOrder?'Accepting…':rows.length?'Add to trip':'Accept delivery'}</button>
      </div>`;
      if(focusedAction)panel.footer.querySelector('[data-dispatch="'+focusedAction+'"]:enabled')?.focus({preventScroll:true});
      if(panel.loadingId!==current.id){
        panel.loadingId=current.id;
        void rpc('papalita_rider_trip_offers').then(items=>{
          if(dispatch!==panel||!panel.dialog.open||panel.offerId!==current.id||!Array.isArray(items))return;
          panel.pins=items.find(item=>item.id===current.id)||null;
          updateDispatch();
        }).catch(error=>{
          if(dispatch===panel&&!['PGRST202','42883'].includes(error.code)){
            panel.info.textContent='Offer map data could not load. The delivery details are still available.';
          }
        });
      }
    }

    function openDispatch(offer) {
      if(document.querySelector('.pr-dialog[open]'))return false;
      const dialog=modal('Delivery map',`
        <div class="pr-trip-map" data-trip-map aria-label="Delivery offer map"></div>
        <p class="pr-trip-map-note" data-trip-map-note role="status"></p>
        <p class="pr-trip-info" data-dispatch-info role="status"></p>
        <div data-live-jobs></div>`);
      dialog.classList.add('pr-trip-panel');
      const footer=document.createElement('footer');
      footer.className='pr-trip-controls';
      dialog.append(footer);
      const map=window.PapalitaRiderTripMap.create(dialog.querySelector('[data-trip-map]'),dialog.querySelector('[data-trip-map-note]'));
      const info=dialog.querySelector('[data-dispatch-info]');
      dispatch={dialog,map,footer,info,sheet:dialog.querySelector('[data-live-jobs]'),offerId:offer?.id||''};
      const panel=dispatch;
      dialog.addEventListener('close',()=>{
        map.close();
        if(dispatch===panel)dispatch=null;
      },{once:true});
      dialog.addEventListener('click',event=>{
        const action=event.target.closest('[data-dispatch]')?.dataset.dispatch;
        if(!action||savingOrder)return;
        if(action==='back'){dialog.close();return;}
        const order=offers.find(item=>item.id===panel.offerId);
        if(!order)return;
        if(action==='skip'){skipped.add(order.id);paint();updateDispatch();return;}
        if(action==='accept'&&online===true&&!savingAvailability){
          info.textContent='';
          void save(order,'claim');
        }
      });
      updateDispatch();
      return true;
    }

    function openInitialMap() {
      if(!firstMap||!tripEnabled||online===null||document.querySelector('.pr-dialog[open]'))return;
      firstMap=false;
      const order=rows.find(item=>item.rider_picked_up_at)||rows[0];
      if(order){selectedId=order.id;view='my';paint();openTrip(order);}
      else openDispatch();
    }

    async function checkTrip(){
      if(tripEnabled||tripUnavailable||checkingTrip||!window.PapalitaRiderTrip?.open)return;
      checkingTrip=true;
      try{
        if(Array.isArray(await rpc('papalita_rider_trip_orders'))&&alive()){
          tripEnabled=true;
          if(share)void end();
          paint();
          openInitialMap();
        }
      }catch(error){
        tripUnavailable=['PGRST202','42883'].includes(error.code);
      }finally{checkingTrip=false;}
    }

    async function showHistory(){
      if(!alive()||loadingHistory)return;
      const panel=historyPage;
      loadingHistory=true;
      panel.setAttribute('role','status');
      panel.textContent='Loading earnings…';
      try{
        const history=await rpc('papalita_rider_earnings');
        if(!alive())return;
        panel.removeAttribute('role');
        const completedCount=Number(history.count)||0;
        panel.innerHTML=`<div class="pr-earnings-grid">
          <div class="pr-earnings-total">
            <span>Total delivery earnings</span><strong>${peso.format(Number(history.total))}</strong>
            <p>Full delivery fee payout</p>
          </div>
          <div class="pr-earnings-total pr-earnings-count">
            <span>Completed trips</span><strong>${completedCount}</strong>
            <p>${completedCount===1?'Completed delivery':'Completed deliveries'}</p>
          </div>
        </div>
        ${history.missing_fees?'<p class="pr-status-note">Some completed orders have no recorded delivery fee.</p>':''}
        ${history.recent.length?'<h2 class="pr-history-title">Recent deliveries</h2><ul class="pr-history-list">'+history.recent.map(row=>`<li>
          <div><b>${escape(row.store||'Store')}</b><small>${escape(historyDate.format(new Date(row.delivered_at)))} · #${escape(row.order_id.slice(0,8))}</small></div>
          <strong>${row.earned==null?'Fee unavailable':peso.format(Number(row.earned))}</strong></li>`).join('')+'</ul>'
          :'<p class="pr-status-note">Your completed deliveries will appear here.</p>'}`;
      }catch{if(alive())panel.textContent='Could not load your earnings. Tap Refresh to try again.';}
      finally{loadingHistory=false;}
    }

    function reportProblem(order){
      const dialog=modal('Report a problem',`<form data-pr-problem>
        <div class="field"><label for="pr-report-reason">Reason</label>
        <select class="in" id="pr-report-reason" name="reason" required>
          <option value="">Choose a reason</option>
          ${Object.entries(reportReasons).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}
        </select></div>
        <div class="field"><label for="pr-report-note">Note (optional)</label>
          <textarea class="in" id="pr-report-note" name="note" rows="3" maxlength="500"></textarea></div>
        <p class="pr-status-note" role="status"></p>
        <button class="btn p blk" type="submit">Send report</button>
      </form>`);
      const form=dialog.querySelector('form');
      const button=form.querySelector('button');
      const status=form.querySelector('[role=status]');
      let requestId, previous;
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!alive()||button.disabled)return;
        const fields=new FormData(form);
        const reason=fields.get('reason'),note=fields.get('note').trim();
        const key=JSON.stringify([reason,note]);
        if(key!==previous){requestId=crypto.randomUUID();previous=key;}
        button.disabled=true;
        status.textContent='Sending…';
        try{
          const sent=await rpc('papalita_rider_report_problem',{
            p_report_id:requestId,p_order_id:order.id,p_assignment_version:order.assignment_version,
            p_reason:reason,p_note:note
          });
          if(!sent)throw Error('The report could not be saved. Please try again.');
          if(alive())tell('Problem reported to Papalita admin.');
          if(dialog.open)dialog.close();
        }catch(error){if(dialog.open)status.textContent=error.message;}
        finally{button.disabled=false;}
      };
    }

    async function setAvailability(){
      if(!alive()||online===null||savingAvailability)return;
      const next=availability.checked;
      savingAvailability=true;
      ++jobsRevision;
      paint();
      try{
        const saved=await rpc('papalita_rider_set_online',{p_online:next});
        if(!alive())return;
        if(saved!==next)throw Error('Availability could not be confirmed. Please try again.');
        online=saved;
        if(!online)offers=[];
        tell(online?'You’re online. New deliveries will appear in Available.':'You’re offline. Your accepted deliveries stay in My deliveries.');
      }catch(error){if(alive())tell(error.message);}
      finally{
        savingAvailability=false;
        if(alive()){paint();void refresh();}
      }
    }

    function confirmAction(order,action) {
      const deliver=action==='deliver';
      const dialog=modal(deliver?'Mark this order delivered?':'Release this job?',
        `<p>${deliver?'Confirm once the customer has received the order.':'Another rider can accept this order after you release it.'}</p>
        <div class="pr-account-actions"><button type="button" class="btn p blk" data-pr-confirm>${deliver?'Mark delivered':'Release job'}</button>
        <button type="button" class="btn s blk" data-pr-back>Go back</button></div>`);
      confirmedAction=dialog;
      dialog.querySelector('[data-pr-back]').onclick=()=>dialog.close();
      dialog.querySelector('[data-pr-confirm]').onclick=()=>{
        dialog.close();
        void save(order,action);
      };
      dialog.addEventListener('close',()=>{if(confirmedAction===dialog)confirmedAction=null;},{once:true});
    }
    async function save(order, action) {
      if(!alive()||savingOrder)return;
      savingOrder=order.id;
      ++jobsRevision;
      tell('');
      paint();
      updateDispatch();
      try{
        if(action==='claim'){
          const version=await rpc('papalita_rider_claim',{p_order_id:order.id});
          if(!alive())return;
          if(!version)throw Error('Acceptance could not be confirmed. Tap Refresh.');
          offers=offers.filter(offer=>offer.id!==order.id);
          view='my';
          selectedId=order.id;
          completedId='';
          tell('Delivery accepted.');
          if(tripEnabled){
            acceptedTripId=order.id;
            if(dispatch?.dialog.open)dispatch.dialog.close();
          }
        }else if(action==='accept'||action==='pickup'){
          const progress=await rpc('papalita_tracking_rider_progress',{
            p_order_id:order.id,p_assignment_version:order.assignment_version,p_action:action
          });
          if(!alive())return;
          if(!progress?.rider_accepted_at || (action==='pickup'&&!progress.rider_picked_up_at)){
            throw Error('The delivery update could not be confirmed. Please try again.');
          }
          Object.assign(order,progress);
          tell(action==='accept'?'Assignment accepted.':'Pickup confirmed. You can now share live GPS.');
        }else{
          const saved=await rpc('papalita_rider_finish_step',{
            p_order_id:order.id,p_assignment_version:order.assignment_version,p_action:action
          });
          if(!alive())return;
          if(!saved)throw Error('The delivery update could not be confirmed. Please try again.');
          if(share?.id===order.id)void end();
          rows=rows.filter(row=>row.id!==order.id);
          completedId=action==='deliver'?order.id:'';
          tell(action==='deliver'?'Order marked delivered.':'Job released back to Available Deliveries.');
        }
      }catch(error){
        if(alive()){
          tell(error.message);
          if(action==='claim'&&dispatch?.dialog.open)dispatch.info.textContent=error.message;
        }
      }finally{
        savingOrder=null;
        if(alive()){paint();updateDispatch();void refresh();}
      }
    }
    async function refresh() {
      if(!alive() || refreshing || savingOrder || savingAvailability || document.hidden)return;
      refreshing=true;
      refreshButton.setAttribute('aria-busy','true');
      const revision=jobsRevision;
      try {
        const snapshot=await rpc('papalita_rider_dashboard');
        if(!alive()||revision!==jobsRevision)return;
        if(!Array.isArray(snapshot?.assigned)||!Array.isArray(snapshot?.available))throw Error('Could not load deliveries.');
        online=snapshot.online===true;
        rows=snapshot.assigned;
        offers=snapshot.available;
        if(!view)view=rows.length?'my':'available';
        if(share&&!rows.some(o=>o.id===share.id&&o.status==='out_for_delivery'&&o.assignment_version===share.version)){
          void end('This delivery has ended or was reassigned.');
        }
        if(mapDialog&&!rows.some(order=>order.id===mapDialog.id&&order.assignment_version===mapDialog.version
          &&!!order.rider_picked_up_at===mapDialog.pickedUp)){
          mapDialog.dialog.close();
        }
        loadStatus.textContent='';
        paint();
        updateDispatch();
        if(acceptedTripId){
          const accepted=rows.find(row=>row.id===acceptedTripId);
          if(accepted&&!document.querySelector('.pr-dialog[open]')){
            acceptedTripId='';
            openTrip(accepted);
          }
        }
        if(tripEnabled)openInitialMap();
        else void checkTrip();
      } catch(error) {
        if(alive()&&revision===jobsRevision){
          const code=/^[A-Z0-9]{5,10}$/.test(error.code||'')?error.code:'';
          if(code==='PGRST202'||code==='42883'){
            loadStatus.textContent='Delivery setup is incomplete. Contact Papalita support.';
          }else if(code==='42501'){
            loadStatus.textContent='Your account could not access deliveries. Contact Papalita support.';
          }else if(code){
            loadStatus.textContent='The server could not load deliveries. Contact Papalita support with code '+code+'.';
          }else{
            loadStatus.textContent=key?'Could not refresh. Showing the last loaded deliveries. Tap Refresh to try again.'
              :'Could not load deliveries. Tap Refresh to try again.';
          }
        }
      } finally {
        refreshing=false;
        refreshButton.removeAttribute('aria-busy');
        if(alive()&&revision!==jobsRevision&&!savingOrder)void refresh();
      }
    }
    async function sendDeliveryPhoto(order, kind) {
      const draft=getPhotoDraft(order.id,kind);
      if (!alive() || !draft?.base64 || draft.sending || draft.loading) return;
      const base64=draft.base64;
      setPhotoDraft(order.id,kind,{sending:true,error:'',status:'Sending photo…'});
      paint();
      try {
        const rpcAction=kind==='store'?'pickup_photo':'proof';
        const result=await rpc('papalita_rider_trip_action',{
          p_order_id:order.id,
          p_action:rpcAction,
          p_photo:base64
        });
        if (!alive()) return;
        if (result?.id!==order.id) throw Error('Could not confirm photo upload. Please try again.');
        Object.assign(order,result);
        saveSentPhoto(order.id,kind,base64);
        setPhotoDraft(order.id,kind,{base64:'',sending:false,error:'',status:kind==='store'?'Store photo sent.':'House arrival photo sent.'});
        tell(kind==='store'?'Store / order photo sent.':'Customer house arrival photo sent.');
        paint();
        void refresh();
      } catch(error) {
        if (!alive()) return;
        setPhotoDraft(order.id,kind,{sending:false,error:error.message||'Could not send photo. Please try again.'});
        paint();
      }
    }
    const handlePhotoChange=async event=>{
      const input=event.target.closest('input[data-photo-input]');
      if (!input) return;
      const kind=input.dataset.photoInput, id=input.dataset.orderId, file=input.files?.[0];
      if (!kind || !id || !file) return;
      setPhotoDraft(id,kind,{loading:true,error:'',status:'Preparing photo…'});
      paint();
      try {
        const base64=await compressPhoto(file);
        if (!alive()) return;
        setPhotoDraft(id,kind,{base64,loading:false,error:'',status:'Ready to send'});
      } catch(error) {
        if (!alive()) return;
        setPhotoDraft(id,kind,{loading:false,error:error.message||'Could not read that photo.'});
      } finally {
        if (alive()) paint();
      }
    };
    const click=event=>{
      const button=event.target.closest('[data-delivery-action]');
      if(!button || button.disabled)return;
      const action=button.dataset.deliveryAction;
      const id=button.dataset.orderId;
      if(Object.hasOwn(pageTitles,action)){
        if(view!==action){
          view=action;
          paint();
          window.scrollTo(0,0);
          title.focus({preventScroll:true});
          if(action==='earnings')void showHistory();
        }
        return;
      }
      if(action==='select-offer'){selectedOfferId=id;paint();return;}
      if(action==='go-online'){if(!savingAvailability){availability.checked=true;void setAvailability();}return;}
      if(action==='refresh-jobs'){void refresh();return;}
      if(action==='previous'||action==='next'){selectedId=id;paint();return;}
      if(action==='unskip'){skipped.clear();paint();return;}
      if(action==='skip'){skipped.add(id);if(selectedOfferId===id)selectedOfferId='';paint();return;}
      if(action==='clear-photo'){
        const kind=button.dataset.photoKind;
        if(kind&&id){setPhotoDraft(id,kind,{base64:'',loading:false,error:'',status:''});paint();}
        return;
      }
      if(savingOrder)return;
      if(action==='dispatch'&&tripEnabled){openDispatch();return;}
      if(action==='stop'){void end();return;}
      if(action==='gps'){void start(id);return;}
      const order=(['claim','offer'].includes(action)?offers:rows).find(row=>row.id===id);
      if(!order)return;
      if(action==='send-photo'){
        const kind=button.dataset.photoKind;
        if(kind)void sendDeliveryPhoto(order,kind);
        return;
      }
      if(action==='offer'&&tripEnabled){openDispatch(order);return;}
      if(action==='report'){reportProblem(order);return;}
      if(action==='map'){openStreetMap(order);return;}
      if(action==='trip'&&tripEnabled){openTrip(order);return;}
      if(action==='claim'&&(online!==true||savingAvailability))return;
      if(action==='deliver'||action==='release'){
        if(!confirmedAction?.open)confirmAction(order,action);
        return;
      }
      void save(order,action);
    };
    const leaving=()=>{void end();};
    const visibility=()=>{
      if(!alive())return;
      if(document.hidden){
        if(share)tell('GPS paused while Papalita is in the background.');
        return;
      }
      void refresh();
      if(share)sample(share);
    };
    function startDashboardGps(silent = false) {
      if (!dashboardMap || dashGpsWatch !== null) return;
      if (!navigator.geolocation) {
        if (!silent && dashMapNote) { dashMapNote.textContent = 'Location is unavailable on this device.'; dashMapNote.hidden = false; }
        return;
      }
      if (!silent && dashGpsBtn) dashGpsBtn.textContent = 'Locating…';
      dashGpsWatch = navigator.geolocation.watchPosition(({ coords }) => {
        if (!alive() || document.hidden) return;
        dashboardMap.gps(coords.latitude, coords.longitude);
        if (dashGpsBtn) dashGpsBtn.textContent = 'Center on me';
        if (dashRouteBtn) dashRouteBtn.disabled = dashRouting || !dashboardMap.getTarget();
      }, () => {
        if (dashGpsWatch !== null) navigator.geolocation.clearWatch(dashGpsWatch);
        dashGpsWatch = null;
        if (dashGpsBtn) dashGpsBtn.textContent = 'My location';
        if (!silent && dashMapNote) { dashMapNote.textContent = 'Could not read GPS location. Allow location permission.'; dashMapNote.hidden = false; }
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
    }
    if (dashGpsBtn && dashboardMap) {
      dashGpsBtn.onclick = () => {
        if (dashGpsWatch !== null) {
          dashboardMap.panToRider();
          return;
        }
        startDashboardGps(false);
      };
      if (window.isSecureContext && navigator.permissions?.query) {
        void navigator.permissions.query({ name: 'geolocation' }).then(result => {
          if (alive() && result?.state === 'granted') startDashboardGps(true);
        }).catch(() => {});
      }
    }
    if (dashRouteBtn && dashboardMap) {
      dashRouteBtn.onclick = async () => {
        if (dashRouting || dashRouteBtn.disabled) return;
        dashRouting = true;
        dashRouteBtn.disabled = true;
        dashRouteBtn.textContent = 'Routing…';
        try {
          const result = await dashboardMap.routeToTarget();
          if (!result && dashMapNote) {
            dashMapNote.textContent = 'Select an order or turn on My location to draw the route line.';
            dashMapNote.hidden = false;
          }
        } catch {
          if (dashMapNote) {
            dashMapNote.textContent = 'Could not calculate road route right now.';
            dashMapNote.hidden = false;
          }
        } finally {
          dashRouting = false;
          if (dashRouteBtn.isConnected) {
            dashRouteBtn.textContent = 'Route';
            dashRouteBtn.disabled = !dashboardMap.getTarget();
          }
        }
      };
    }
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',leaving);
    workspace.addEventListener('click',click);
    workspace.addEventListener('change',handlePhotoChange);
    const refreshView=()=>view==='earnings'?showHistory():refresh();
    refreshButton.addEventListener('click',refreshView);
    availability.addEventListener('change',setAvailability);
    const poll=setInterval(refresh,5000);
    paint();
    void refresh();
    return ()=>{
      mounted=false;
      clearInterval(poll);
      if(dashGpsWatch!==null)navigator.geolocation.clearWatch(dashGpsWatch);
      dashboardMap?.close();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',leaving);
      workspace.removeEventListener('click',click);
      workspace.removeEventListener('change',handlePhotoChange);
      if(confirmedAction?.open)confirmedAction.close();
      if(dispatch?.dialog.open)dispatch.dialog.close();
      if(tripDialog?.open)tripDialog.close();
      if(mapDialog?.dialog.open)mapDialog.dialog.close();
      refreshButton.removeEventListener('click',refreshView);
      availability.removeEventListener('change',setAvailability);
      void end();
    };
  }
  window.PapalitaLiveRider={mount};
})();
