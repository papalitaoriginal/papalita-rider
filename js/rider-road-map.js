/* Rider street map powered by Mapbox GL JS (with OpenFreeMap fallback when no Mapbox token is set). */
(() => {
  'use strict';

  const MAPBOX_VERSION = '3.9.4';
  const MAPBOX_CDN = `https://api.mapbox.com/mapbox-gl-js/v${MAPBOX_VERSION}/`;
  const MAPLIBRE_CDN = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.1/dist/';
  const DEFAULT_CENTER = [125.5744, 9.4671];

  const OPEN_STYLES = {
    dark: 'https://tiles.openfreemap.org/styles/fiord',
    light: 'https://tiles.openfreemap.org/styles/liberty'
  };

  let loadingEngine = null;
  let lastRouteRequest = 0;

  const point = (lat, lng) => {
    const la = lat === null || lat === undefined || lat === '' ? NaN : Number(lat);
    const lo = lng === null || lng === undefined || lng === '' ? NaN : Number(lng);
    return Number.isFinite(la) && Number.isFinite(lo) && (la !== 0 || lo !== 0) && Math.abs(la) <= 90 && Math.abs(lo) <= 180
      ? [lo, la]
      : null;
  };

  const ALEGRIA_PLACES = [
    { match: /\bkent\s*(?:and|&)\s*kaye\b/i, coords: [125.5742, 9.4675], label: 'Kent and Kaye Bulaloan' },
    { match: /\b(?:dona|doña)\s*conchita\b|\blakeview\b/i, coords: [125.5632, 9.4572], label: 'Doña Conchita Lakeview Resort' },
    { match: /\bpoblacion\b/i, coords: [125.5744, 9.4671], label: 'Poblacion, Alegria' },
    { match: /\banahaw\b/i, coords: [125.5795, 9.4558], label: 'Anahaw, Alegria' },
    { match: /\bsan\s*juan\b/i, coords: [125.5665, 9.4760], label: 'San Juan, Alegria' },
    { match: /\bsan\s*pedro\b/i, coords: [125.5762, 9.4865], label: 'San Pedro, Alegria' },
    { match: /\bombong\b/i, coords: [125.5568, 9.4480], label: 'Ombong, Alegria' },
    { match: /\bjulio\s*ouano\b/i, coords: [125.5880, 9.4712], label: 'Julio Ouano, Alegria' },
    { match: /\bgamuton\b/i, coords: [125.5612, 9.4960], label: 'Gamuton, Alegria' },
    { match: /\bpongtud\b/i, coords: [125.5895, 9.4425], label: 'Pongtud, Alegria' },
    { match: /\bbudlingin\b/i, coords: [125.6050, 9.4585], label: 'Budlingin, Alegria' },
    { match: /\balipao\b/i, coords: [125.5505, 9.4310], label: 'Alipao, Alegria' },
    { match: /\bferlda\b/i, coords: [125.5960, 9.4250], label: 'Ferlda, Alegria' },
    { match: /\bcamp\s*eduard\b/i, coords: [125.6120, 9.4460], label: 'Camp Eduard, Alegria' }
  ];
  const geocodeCache = new Map();

  function getMapboxToken() {
    const cfg = window.FOODIE_CONFIG?.maps;
    const riderCfg = window.PAPALITA_RIDER_MAPS;
    const candidate = cfg?.token || cfg?.mapboxToken || riderCfg?.mapboxToken || '';
    return String(candidate).trim();
  }

  function isDarkTheme() {
    return document.documentElement.dataset.prTheme === 'dark';
  }

  function getStyleUrl(mode, hasMapbox) {
    const cfg = window.FOODIE_CONFIG?.maps || {};
    if (hasMapbox) {
      if (mode === 'satellite') return cfg.styleSatellite || 'mapbox://styles/mapbox/satellite-streets-v12';
      if (mode === 'light') return cfg.styleLight || 'mapbox://styles/mapbox/navigation-day-v1';
      return cfg.styleDark || 'mapbox://styles/mapbox/navigation-night-v1';
    }
    return mode === 'light' ? OPEN_STYLES.light : OPEN_STYLES.dark;
  }

  function loadAssets(cssHref, jsSrc, { cssIntegrity, jsIntegrity, checkReady }) {
    const css = Object.assign(document.createElement('link'), {
      rel: 'stylesheet',
      href: cssHref,
      crossOrigin: 'anonymous'
    });
    if (cssIntegrity) css.integrity = cssIntegrity;

    const script = Object.assign(document.createElement('script'), {
      src: jsSrc,
      crossOrigin: 'anonymous'
    });
    if (jsIntegrity) script.integrity = jsIntegrity;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Map library timed out')), 12000);
      Promise.all([css, script].map(node => new Promise((done, fail) => {
        node.onload = done;
        node.onerror = fail;
        document.head.append(node);
      }))).then(() => {
        const api = checkReady();
        if (api?.Map) resolve(api);
        else reject(Error('Map library unavailable'));
      }, reject).finally(() => clearTimeout(timeout));
    }).catch(error => {
      css.remove();
      script.remove();
      throw error;
    });
  }

  function loadMapEngine() {
    const token = getMapboxToken();
    const wantMapbox = Boolean(token);
    if (loadingEngine && loadingEngine.wantMapbox === wantMapbox && loadingEngine.token === token) {
      return loadingEngine.promise;
    }

    const promise = wantMapbox
      ? loadAssets(MAPBOX_CDN + 'mapbox-gl.css', MAPBOX_CDN + 'mapbox-gl.js', {
          checkReady: () => window.mapboxgl
        }).then(api => {
          api.accessToken = token;
          return { api, provider: 'mapbox', token };
        })
      : loadAssets(MAPLIBRE_CDN + 'maplibre-gl.css', MAPLIBRE_CDN + 'maplibre-gl.js', {
          cssIntegrity: 'sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK',
          jsIntegrity: 'sha384-nXMl9YiLoSG5KBPTFgvxVuIqQQcqIvo0bFrvoEaGJC6r7IibIzF1S36Zbf/sKBtL',
          checkReady: () => window.maplibregl
        }).then(api => ({ api, provider: 'openfreemap', token: '' }));

    loadingEngine = {
      wantMapbox,
      token,
      promise: promise.catch(error => {
        loadingEngine = null;
        throw error;
      })
    };
    return loadingEngine.promise;
  }

  function buildCircleRing(centerLngLat, radiusMeters = 250, steps = 48) {
    const [lng, lat] = centerLngLat;
    const latRad = (lat * Math.PI) / 180;
    const degLat = radiusMeters / 111320;
    const degLng = radiusMeters / (111320 * Math.max(0.2, Math.cos(latRad)));
    const ring = [];
    for (let i = 0; i <= steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      ring.push([
        lng + Math.cos(angle) * degLng,
        lat + Math.sin(angle) * degLat
      ]);
    }
    return [ring];
  }

  function applyAreaLayers(map, geojson) {
    if (!map || !geojson) return;
    try {
      const source = map.getSource('papalita-rider-areas');
      if (source) {
        source.setData(geojson);
        return;
      }
      const beforeId = map.getLayer('papalita-rider-route-casing') ? 'papalita-rider-route-casing' : undefined;
      map.addSource('papalita-rider-areas', { type: 'geojson', data: geojson });
      map.addLayer({
        id: 'papalita-rider-areas-fill',
        type: 'fill',
        source: 'papalita-rider-areas',
        paint: {
          'fill-color': ['match', ['get', 'kind'], 'store', '#26c876', '#f59e0b'],
          'fill-opacity': ['match', ['get', 'kind'], 'store', 0.16, 0.2]
        }
      }, beforeId);
      map.addLayer({
        id: 'papalita-rider-areas-outline',
        type: 'line',
        source: 'papalita-rider-areas',
        paint: {
          'line-color': ['match', ['get', 'kind'], 'store', '#26c876', '#f59e0b'],
          'line-width': 2.2,
          'line-opacity': 0.85,
          'line-dasharray': [3, 2]
        }
      }, beforeId);
    } catch (_) {
      // Wait for style.load to re-apply.
    }
  }

  function clearAreas(map) {
    if (!map) return;
    map.__papalitaAreaData = null;
    try {
      if (map.getLayer('papalita-rider-areas-outline')) map.removeLayer('papalita-rider-areas-outline');
      if (map.getLayer('papalita-rider-areas-fill')) map.removeLayer('papalita-rider-areas-fill');
      if (map.getSource('papalita-rider-areas')) map.removeSource('papalita-rider-areas');
    } catch (_) {}
  }

  function drawAreas(map, zones) {
    if (!map) return;
    const valid = (zones || []).filter(z => Array.isArray(z?.center) && z.center.length === 2);
    if (!valid.length) {
      clearAreas(map);
      return;
    }
    const geojson = {
      type: 'FeatureCollection',
      features: valid.map(zone => ({
        type: 'Feature',
        properties: {
          kind: zone.kind === 'store' ? 'store' : 'drop',
          label: zone.label || ''
        },
        geometry: {
          type: 'Polygon',
          coordinates: buildCircleRing(zone.center, Number(zone.radiusMeters) || 240)
        }
      }))
    };
    map.__papalitaAreaData = geojson;
    applyAreaLayers(map, geojson);
  }

  function applyRouteLayers(map, geojson) {
    if (!map || !geojson) return;
    try {
      const source = map.getSource('papalita-rider-route');
      if (source) {
        source.setData(geojson);
        return;
      }
      map.addSource('papalita-rider-route', { type: 'geojson', data: geojson });
      map.addLayer({
        id: 'papalita-rider-route-casing',
        type: 'line',
        source: 'papalita-rider-route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#064e3b', 'line-width': 8, 'line-opacity': 0.9 }
      });
      map.addLayer({
        id: 'papalita-rider-route',
        type: 'line',
        source: 'papalita-rider-route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#26c876', 'line-width': 4.5, 'line-opacity': 1 }
      });
    } catch (_) {
      // Wait for style.load to re-apply.
    }
  }

  function clearRoute(map) {
    if (!map) return;
    map.__papalitaRouteData = null;
    try {
      if (map.getLayer('papalita-rider-route')) map.removeLayer('papalita-rider-route');
      if (map.getLayer('papalita-rider-route-casing')) map.removeLayer('papalita-rider-route-casing');
      if (map.getSource('papalita-rider-route')) map.removeSource('papalita-rider-route');
    } catch (_) {}
  }

  function drawRoute(map, path, { fallback = false } = {}) {
    if (!map || !Array.isArray(path) || path.length < 2) return;
    const geojson = {
      type: 'Feature',
      properties: { fallback: Boolean(fallback) },
      geometry: { type: 'LineString', coordinates: path }
    };
    map.__papalitaRouteData = geojson;
    applyRouteLayers(map, geojson);
  }

  async function resolvePlaceCoords(query, { kind = 'drop', signal } = {}) {
    const clean = String(query || '').trim();
    if (!clean) return null;
    const cacheKey = `${kind}:${clean.toLowerCase()}`;
    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

    const localMatch = ALEGRIA_PLACES.find(item => item.match.test(clean));
    if (localMatch) {
      geocodeCache.set(cacheKey, localMatch.coords);
      return localMatch.coords;
    }

    const token = getMapboxToken();
    if (token) {
      try {
        const searchText = /Surigao del Norte/i.test(clean)
          ? clean
          : `${clean}${/\bAlegria\b/i.test(clean) ? '' : ', Alegria'}, Surigao del Norte`;
        const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(searchText)}.json?bbox=125.44,9.32,125.74,9.62&proximity=125.5744,9.4671&country=PH&limit=1&access_token=${encodeURIComponent(token)}`;
        const res = await fetch(url, { signal });
        if (res.ok) {
          const data = await res.json();
          const center = data?.features?.[0]?.center;
          const resolved = Array.isArray(center) ? point(center[1], center[0]) : null;
          if (resolved) {
            geocodeCache.set(cacheKey, resolved);
            return resolved;
          }
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
      }
    }

    const fallback = kind === 'store' ? [125.5744, 9.4671] : [125.5782, 9.4628];
    geocodeCache.set(cacheKey, fallback);
    return fallback;
  }

  async function fetchRoute(fromOrWaypoints, toOrSignal, maybeSignal) {
    const isList = Array.isArray(fromOrWaypoints) && Array.isArray(fromOrWaypoints[0]);
    const waypoints = (isList ? fromOrWaypoints : [fromOrWaypoints, toOrSignal]).filter(
      pair => Array.isArray(pair) && pair.length === 2
    );
    const signal = isList ? toOrSignal : maybeSignal;
    if (waypoints.length < 2) throw Error('Need at least two points for a route');

    const token = getMapboxToken();
    const coords = waypoints.map(pair => pair.map(n => Number(n).toFixed(5)).join(',')).join(';');

    if (token) {
      const profiles = ['driving-traffic', 'driving'];
      for (const profile of profiles) {
        const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${coords}?geometries=geojson&overview=full&access_token=${encodeURIComponent(token)}`;
        const res = await fetch(url, { signal });
        if (!res.ok) continue;
        const data = await res.json();
        const route = data?.routes?.[0];
        const path = route?.geometry?.coordinates?.map(([lng, lat]) => point(lat, lng));
        if (data?.code === 'Ok' && path?.length >= 2 && path.every(Boolean)) {
          return {
            path,
            distanceMeters: Number(route.distance) || 0,
            durationSeconds: Number(route.duration) || 0,
            provider: 'mapbox'
          };
        }
      }
      throw Error('No Mapbox road route');
    }

    const endpoint = window.FOODIE_CONFIG?.maps?.riderRoute ||
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
    const result = await fetch(endpoint + coords + '?geometries=geojson&overview=simplified', { signal });
    if (!result.ok) throw Error('Route lookup failed');
    const data = await result.json();
    const route = data?.routes?.[0];
    const path = route?.geometry?.coordinates?.map(([lng, lat]) => point(lat, lng));
    if (data?.code !== 'Ok' || path?.length < 2 || !path?.every(Boolean)) throw Error('No road route');
    return {
      path,
      distanceMeters: Number(route.distance) || 0,
      durationSeconds: Number(route.duration) || 0,
      provider: 'osrm'
    };
  }

  function formatRouteSummary(distanceMeters, durationSeconds) {
    const parts = [];
    if (Number.isFinite(distanceMeters) && distanceMeters > 0) {
      parts.push(distanceMeters >= 1000
        ? (distanceMeters / 1000).toFixed(1) + ' km'
        : Math.round(distanceMeters) + ' m');
    }
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      parts.push('~' + Math.max(1, Math.round(durationSeconds / 60)) + ' min ride');
    }
    return parts.join(' · ');
  }

  function create(container, onStatus) {
    let map, resize, themeObserver, closed = false, loadTimeout;
    let status = '';
    let manualMode = null;

    const setStatus = message => {
      if (!closed && message !== status) {
        status = message;
        onStatus(message);
      }
    };

    const canvas = document.createElement('div');
    canvas.className = 'pr-vector-map';

    const toolbar = document.createElement('div');
    toolbar.className = 'pr-map-style-switch';
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', 'Map style');

    const ready = loadMapEngine().then(({ api, provider }) => {
      if (closed || !container.isConnected) return null;
      const hasMapbox = provider === 'mapbox';
      let activeMode = isDarkTheme() ? 'dark' : 'light';

      container.append(canvas);
      container.append(toolbar);

      const modes = hasMapbox
        ? [['dark', 'Night'], ['light', 'Day'], ['satellite', 'Satellite']]
        : [['dark', 'Night'], ['light', 'Day']];

      toolbar.innerHTML = modes.map(([mode, label]) =>
        `<button type="button" data-map-style="${mode}" aria-pressed="${mode === activeMode}">${label}</button>`
      ).join('');

      map = new api.Map({
        container: canvas,
        style: getStyleUrl(activeMode, hasMapbox),
        center: DEFAULT_CENTER,
        zoom: 14,
        maxZoom: 19,
        dragRotate: false,
        touchPitch: false,
        attributionControl: false
      });

      map.touchZoomRotate.disableRotation();
      map.addControl(new api.NavigationControl({ showCompass: false }), 'top-right');
      if (api.AttributionControl) {
        map.addControl(new api.AttributionControl({ compact: true }), 'bottom-right');
      }

      const syncButtons = () => {
        toolbar.querySelectorAll('[data-map-style]').forEach(btn => {
          btn.setAttribute('aria-pressed', String(btn.dataset.mapStyle === activeMode));
        });
      };

      const switchMode = (nextMode, userTriggered = false) => {
        if (!map || closed || nextMode === activeMode) return;
        activeMode = nextMode;
        if (userTriggered) manualMode = nextMode;
        syncButtons();
        map.setStyle(getStyleUrl(nextMode, hasMapbox));
      };

      toolbar.addEventListener('click', event => {
        const btn = event.target.closest('[data-map-style]');
        if (!btn) return;
        switchMode(btn.dataset.mapStyle, true);
      });

      themeObserver = new MutationObserver(() => {
        if (manualMode) return;
        switchMode(isDarkTheme() ? 'dark' : 'light', false);
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-pr-theme'] });

      map.on('style.load', () => {
        if (map.__papalitaAreaData) {
          applyAreaLayers(map, map.__papalitaAreaData);
        }
        if (map.__papalitaRouteData) {
          applyRouteLayers(map, map.__papalitaRouteData);
        }
      });

      map.on('error', event => {
        const httpStatus = event?.error?.status;
        if (hasMapbox && (httpStatus === 401 || httpStatus === 403)) {
          setStatus('Mapbox rejected the access token. Verify the public token in js/config.js.');
        } else {
          setStatus('Some street map tiles could not load.');
        }
      });

      loadTimeout = setTimeout(() => setStatus('The street map is taking longer than expected.'), 12000);
      map.on('idle', () => {
        clearTimeout(loadTimeout);
        if (map.isStyleLoaded() && map.areTilesLoaded()) setStatus('');
      });

      if (typeof ResizeObserver === 'function') {
        resize = new ResizeObserver(() => map?.resize());
        resize.observe(container);
      }

      return { map, api, provider };
    }).catch(() => {
      clearTimeout(loadTimeout);
      resize?.disconnect();
      themeObserver?.disconnect();
      map?.remove();
      map = null;
      canvas.remove();
      toolbar.remove();
      setStatus('The street map could not load on this device.');
      return null;
    });

    return {
      ready,
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(loadTimeout);
        resize?.disconnect();
        themeObserver?.disconnect();
        map?.remove();
        canvas.remove();
        toolbar.remove();
      }
    };
  }

  function fit(map, api, places, padding = 32, maxZoom = 16) {
    if (!places.length || !map || !api) return;
    const [first] = places;
    if (places.every(p => p[0] === first[0] && p[1] === first[1])) {
      map.jumpTo({ center: first, zoom: maxZoom });
      return;
    }
    const bounds = new api.LngLatBounds(first, first);
    places.forEach(p => bounds.extend(p));
    const insets = { top: Math.max(54, padding), right: padding, bottom: Math.max(56, padding), left: padding };
    map.fitBounds(bounds, { padding: insets, maxZoom, animate: false });
  }

  function mount(dialog, order, onTheWay) {
    const pickup = point(order.pickup_lat, order.pickup_lng) || point(order.store_lat, order.store_lng);
    const drop = point(order.drop_lat, order.drop_lng) || point(order.area_lat, order.area_lng);
    const target = onTheWay ? (drop || pickup) : (pickup || drop);
    const status = dialog.querySelector('[data-map-status]');
    const locationButton = dialog.querySelector('[data-map-gps]');
    const routeButton = dialog.querySelector('[data-map-route]');
    const mapNode = dialog.querySelector('[data-map-canvas]');

    let map, api, riderMarker, current, watchId = null, request, closed = false, mapLoaded = false, mapNotice = '', guidance = '';
    const active = () => dialog.open && !closed && dialog.isConnected;
    const missingPin = onTheWay
      ? 'The customer can set a drop-off pin in order tracking.'
      : 'A Papalita admin can save this store’s pickup pin.';
    const tell = message => {
      guidance = message;
      status.textContent = mapNotice || guidance;
    };
    const updateRouteButton = () => {
      routeButton.disabled = !mapLoaded || !(target && (current || (pickup && drop))) || !!request;
    };

    const renderer = create(mapNode, message => {
      mapNotice = message;
      status.textContent = message ? message + ' Use the directions link below if needed.' : guidance;
    });

    function stopWatch() {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }

    function close() {
      if (closed) return;
      closed = true;
      stopWatch();
      request?.abort();
      document.removeEventListener('visibilitychange', pause);
      window.removeEventListener('pagehide', close);
      renderer.close();
    }

    function pause() {
      if (!document.hidden || watchId === null) return;
      stopWatch();
      riderMarker?.remove();
      riderMarker = null;
      current = null;
      updateRouteButton();
      request?.abort();
      locationButton.textContent = 'Show my location';
      tell('GPS paused. Tap Show my location to resume.');
    }

    dialog.addEventListener('close', close, { once: true });
    document.addEventListener('visibilitychange', pause);
    window.addEventListener('pagehide', close, { once: true });

    function pin(position, kind, symbol, label) {
      const element = document.createElement('div');
      element.className = 'pr-map-pin ' + kind;
      element.title = label;
      element.innerHTML = symbol;
      return new api.Marker({ element }).setLngLat(position).addTo(map);
    }

    const motorSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="m9 17 3-7h4l3 5M8 13h4M13 7h3l1 3"/></svg>';

    async function drawOrderRoute(startPos) {
      const waypoints = startPos
        ? (onTheWay ? [startPos, drop || pickup] : [startPos, pickup, drop].filter(Boolean))
        : [pickup, drop].filter(Boolean);
      if (waypoints.length < 2) return;
      request?.abort();
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 12000);
      updateRouteButton();
      try {
        const result = await fetchRoute(waypoints, request.signal);
        if (!active() || document.hidden) return;
        drawRoute(map, result.path);
        fit(map, api, result.path, 34, 17);
        const summary = formatRouteSummary(result.distanceMeters, result.durationSeconds);
        tell(summary ? `Route ready · ${summary}` : 'Road route ready.');
      } catch {
        if (!active() || document.hidden) return;
        drawRoute(map, waypoints, { fallback: true });
        fit(map, api, waypoints, 34, 16);
      } finally {
        clearTimeout(timeout);
        request = null;
        if (active()) updateRouteButton();
      }
    }

    renderer.ready.then(loaded => {
      if (!active() || !loaded) return;
      ({ map, api } = loaded);
      mapLoaded = map.loaded();
      if (!mapLoaded) map.once('load', () => { mapLoaded = true; updateRouteButton(); });
      const zones = [];
      if (pickup) {
        pin(pickup, 'pr-map-pickup', 'S', order.store || 'Store pickup');
        zones.push({ center: pickup, radiusMeters: 120, kind: 'store' });
      }
      if (drop) {
        pin(drop, 'pr-map-drop', 'D', 'Customer drop-off area');
        zones.push({ center: drop, radiusMeters: 240, kind: 'drop' });
      }
      if (zones.length) drawAreas(map, zones);
      if (!current && pickup) {
        riderMarker = pin(pickup, 'pr-map-rider', motorSvg, 'Rider route start');
      }
      fit(map, api, [pickup, drop].filter(Boolean), 34);
      locationButton.disabled = false;
      updateRouteButton();
      if (pickup && drop) {
        void drawOrderRoute(null);
      } else {
        tell(target ? 'Tap Show my location to find your live position.' : missingPin);
      }
    });

    locationButton.onclick = () => {
      if (!map) return;
      if (watchId !== null) {
        if (current) map.panTo(current);
        return;
      }
      if (!navigator.geolocation) {
        tell('Location is unavailable on this device.');
        return;
      }
      tell('Waiting for your GPS location…');
      watchId = navigator.geolocation.watchPosition(({ coords }) => {
        if (!active() || document.hidden) return;
        current = point(coords.latitude, coords.longitude);
        if (!current) return;
        if (riderMarker) {
          riderMarker.setLngLat(current);
        } else {
          riderMarker = pin(current, 'pr-map-rider', motorSvg, 'Your location');
        }
        locationButton.textContent = 'Center on me';
        updateRouteButton();
        void drawOrderRoute(current);
      }, () => {
        if (!active()) return;
        stopWatch();
        tell('Your GPS position is unavailable. Check location permission and try again.');
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
    };

    routeButton.onclick = async () => {
      if (!active() || routeButton.disabled) return;
      if (Date.now() - lastRouteRequest < 1500) return;
      lastRouteRequest = Date.now();
      tell('Calculating road route…');
      await drawOrderRoute(current);
      if (active()) routeButton.textContent = 'Update road route';
    };

    return close;
  }

  window.PapalitaRiderMap = {
    mount,
    create,
    fit,
    point,
    drawAreas,
    clearAreas,
    drawRoute,
    clearRoute,
    fetchRoute,
    resolvePlaceCoords,
    formatRouteSummary,
    getProvider: () => (getMapboxToken() ? 'mapbox' : 'openfreemap')
  };
})();
