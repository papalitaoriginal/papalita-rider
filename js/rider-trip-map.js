/* Rider-only map presentation shared by dashboard, dispatch, and trip views. */
(() => {
  'use strict';
  const riderIcon = `<svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
    <g stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 38h18l9-10h12l10 16-10 6H19z" fill="#15a653"/>
      <path d="M27 13c9-5 17 1 16 9l-5 3-4 8 9 7H32l-11-9z" fill="#0c8c47"/>
      <path d="M6 24h16v15H6z" fill="#21b45c"/>
      <circle cx="17" cy="49" r="10" fill="#142b26"/><circle cx="51" cy="49" r="10" fill="#142b26"/>
    </g>
    <g stroke="#173b2a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="17" cy="49" r="9" fill="#182b25"/><circle cx="51" cy="49" r="9" fill="#182b25"/>
      <circle cx="17" cy="49" r="4" fill="#e3e9e6"/><circle cx="51" cy="49" r="4" fill="#e3e9e6"/>
      <path d="M8 39h21l8-9h8l10 10-10 6H27l-9 3z" fill="#16a34a"/>
      <path d="M46 27l5 22m-8-22h5" fill="none"/>
      <rect x="6" y="24" width="17" height="15" rx="3" fill="#30c56b"/><path d="M7 29h15" fill="none"/>
      <path d="M30 23c-4 2-8 8-7 13l12 4 1 7h8l-3-13-7-3 2-6" fill="#149b52"/>
      <path d="M30 36l11 3 1 8h-8l-1-6-8-3z" fill="#243834"/>
      <path d="M32 25l8 4 7-2" fill="none"/>
      <circle cx="35" cy="18" r="8" fill="#18a653"/><path d="M35 17h9l-2 5h-5" fill="#d5f7ee"/>
    </g></svg>`;

  const {
    create: openMap,
    fit,
    point,
    drawAreas,
    clearAreas,
    drawRoute,
    clearRoute,
    fetchRoute,
    resolvePlaceCoords,
    formatRouteSummary
  } = window.PapalitaRiderMap;

  const shortText = (value, max = 18) => {
    const clean = String(value || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
  };

  const samePoint = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) < 0.00025 && Math.abs(a[1] - b[1]) < 0.00025;

  function pointAlongPath(path, ratio = 0.2) {
    if (!Array.isArray(path) || !path.length) return null;
    if (path.length === 1) return path[0];
    const index = Math.min(path.length - 1, Math.max(0, Math.round((path.length - 1) * ratio)));
    return path[index];
  }

  function create(container, note) {
    const stops = [];
    let api, map, closed = false, selection, position, previousPosition, rider, motion;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let requestedFit = true, mapNotice = '', paintedStops = '', paintedZones = '', routeSummary = '';
    let routeAbort = null, geocodeAbort = null, lastRouteKey = '', lastRoutePath = null, routeDebounce = null;

    const renderer = openMap(container, message => {
      mapNotice = message;
      updateNote();
    });

    function updateNote() {
      if (!note) return;
      const { pickup, drop, phase, approxPickup, approxDrop } = selection || {};
      const approxNote = (approxPickup || approxDrop) ? 'Approx. area shown' : '';
      note.textContent = mapNotice || [routeSummary, approxNote].filter(Boolean).join(' · ') || (!selection ? 'Showing Alegria, Surigao del Norte.' :
        phase === 'dispatch' ? [!pickup ? 'Locating store pickup…' : '', drop ? 'Highlighted zone shows the customer order area.' : 'Locating order area…'].filter(Boolean).join(' ') :
        !pickup && !drop ? 'Locating store and customer areas…' : '');
      note.hidden = !note.textContent;
    }

    function getMotorAnchor() {
      if (position) return { coords: position, live: true };
      if (!selection) return null;
      const { pickup, drop, phase } = selection;
      const inTransit = ['transit', 'arrived'].includes(phase);
      if (lastRoutePath?.length >= 2) {
        return { coords: pointAlongPath(lastRoutePath, inTransit ? 0.45 : 0.16), live: false };
      }
      if (pickup && drop && inTransit) {
        return { coords: [(pickup[0] + drop[0]) / 2, (pickup[1] + drop[1]) / 2], live: false };
      }
      const fallback = inTransit ? (drop || pickup) : (pickup || drop);
      return fallback ? { coords: fallback, live: false } : null;
    }

    function buildWaypoints() {
      if (!selection) return [];
      const { pickup, drop, phase } = selection;
      const inTransit = ['transit', 'arrived'].includes(phase);
      if (position) {
        if (inTransit) return [position, drop || pickup].filter(Boolean);
        return [position, pickup, drop].filter(Boolean);
      }
      return [pickup, drop].filter(Boolean);
    }

    function routeKeyFor(waypoints) {
      return waypoints.map(p => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join('>');
    }

    function scheduleAutoRoute() {
      if (!map || !api || closed || !selection) return;
      const waypoints = buildWaypoints();
      if (waypoints.length < 2) return;
      const nextKey = routeKeyFor(waypoints);
      if (nextKey === lastRouteKey) return;
      clearTimeout(routeDebounce);
      routeDebounce = setTimeout(() => {
        if (!closed && selection) void runRoute(false);
      }, 140);
    }

    async function runRoute(forceFit = true) {
      if (!map || !api || closed || !selection) return null;
      const waypoints = buildWaypoints();
      if (waypoints.length < 2) return null;
      const nextKey = routeKeyFor(waypoints);
      lastRouteKey = nextKey;
      routeAbort?.abort();
      routeAbort = new AbortController();
      const activeSignal = routeAbort.signal;
      const timeout = setTimeout(() => routeAbort?.abort(), 12000);
      try {
        const result = await fetchRoute(waypoints, activeSignal);
        if (closed || activeSignal.aborted) return null;
        lastRoutePath = result.path;
        drawRoute(map, result.path);
        if (forceFit || requestedFit) {
          fit(map, api, [...result.path, position].filter(Boolean), 40, 16.5);
          requestedFit = false;
        }
        routeSummary = formatRouteSummary(result.distanceMeters, result.durationSeconds);
        updateNote();
        paintMotor();
        return result;
      } catch (error) {
        if (closed || error?.name === 'AbortError') return null;
        lastRoutePath = waypoints;
        drawRoute(map, waypoints, { fallback: true });
        if (forceFit || requestedFit) {
          fit(map, api, waypoints, 40, 16);
          requestedFit = false;
        }
        routeSummary = 'Direct line between store and order area';
        updateNote();
        paintMotor();
        return { path: waypoints, distanceMeters: 0, durationSeconds: 0, fallback: true };
      } finally {
        clearTimeout(timeout);
        if (routeAbort?.signal === activeSignal) routeAbort = null;
      }
    }

    function paintMotor() {
      if (!map) return;
      const anchor = getMotorAnchor();
      if (anchor?.coords) {
        const nextCoords = anchor.coords;
        if (rider) {
          rider.getElement().classList.toggle('is-preview', !anchor.live);
          rider.getElement().title = anchor.live
            ? 'Your live motorcycle location'
            : 'Rider on route (tap My location for live GPS)';
          if (previousPosition && (nextCoords[0] !== previousPosition[0] || nextCoords[1] !== previousPosition[1])) {
            cancelAnimationFrame(motion);
            if (reduced.matches) rider.setLngLat(nextCoords);
            else {
              const from = rider.getLngLat(), [lng, lat] = nextCoords, start = performance.now();
              const animate = now => {
                const f = Math.min(1, (now - start) / 550);
                rider.setLngLat([from.lng + (lng - from.lng) * f, from.lat + (lat - from.lat) * f]);
                if (f < 1) motion = requestAnimationFrame(animate);
              };
              motion = requestAnimationFrame(animate);
            }
          }
        } else {
          const element = document.createElement('div');
          element.className = 'pr-trip-marker pr-trip-rider' + (anchor.live ? '' : ' is-preview');
          element.title = anchor.live
            ? 'Your live motorcycle location'
            : 'Rider on route (tap My location for live GPS)';
          element.innerHTML = `<span class="pr-trip-rider-halo" aria-hidden="true"></span>${riderIcon}`;
          rider = new api.Marker({ element, offset: [0, -14] }).setLngLat(nextCoords).addTo(map);
        }
        previousPosition = nextCoords;
      } else if (rider) {
        cancelAnimationFrame(motion);
        rider.remove();
        rider = null;
        previousPosition = null;
      }
    }

    function paint() {
      if (!map) return;
      const { pickup, drop, phase, storeLabel, dropLabel } = selection || {};
      const stopKey = JSON.stringify([pickup, drop, phase, storeLabel, dropLabel]);
      if (stopKey !== paintedStops) {
        paintedStops = stopKey;
        stops.splice(0).forEach(marker => marker.remove());
        for (const [coords, label, mark, color, tag] of [
          [pickup, storeLabel || 'Store pickup', 'S', 'pickup', shortText(storeLabel || 'Store', 16)],
          [drop, dropLabel || (phase === 'dispatch' ? 'Order area' : 'Drop-off'), 'D', 'drop', shortText(dropLabel || 'Order area', 16)]
        ]) {
          if (!coords) continue;
          const element = document.createElement('div');
          element.className = 'pr-trip-marker pr-trip-stop-pin';
          element.title = label;
          const badge = document.createElement('b');
          badge.className = color;
          badge.textContent = mark;
          const caption = document.createElement('span');
          caption.className = 'pr-trip-pin-tag ' + color;
          caption.textContent = tag;
          element.append(badge, caption);
          stops.push(new api.Marker({ element, anchor: 'bottom' }).setLngLat(coords).addTo(map));
        }
      }

      const zones = [];
      if (pickup) zones.push({ center: pickup, radiusMeters: 120, kind: 'store', label: storeLabel || 'Store' });
      if (drop) zones.push({ center: drop, radiusMeters: phase === 'dispatch' ? 320 : 145, kind: 'drop', label: dropLabel || 'Order area' });
      const zoneKey = JSON.stringify(zones);
      if (zoneKey !== paintedZones) {
        paintedZones = zoneKey;
        if (zones.length) drawAreas(map, zones);
        else clearAreas(map);
      }

      paintMotor();

      if (requestedFit) {
        const target = ['transit', 'arrived'].includes(phase) ? drop : pickup;
        const places = (target && position && phase !== 'offer' ? [position, target, drop] : [pickup, drop, position]).filter(Boolean);
        fit(map, api, places, 44, 15.8);
        requestedFit = !places.length;
      }

      scheduleAutoRoute();
    }

    async function resolveMissingLocations(orderId) {
      if (!selection || selection.id !== orderId) return;
      if (selection.pickup && selection.drop) return;
      geocodeAbort?.abort();
      geocodeAbort = new AbortController();
      const signal = geocodeAbort.signal;
      const { storeQuery, dropQuery } = selection;
      try {
        const [resolvedPickup, resolvedDrop] = await Promise.all([
          selection.pickup ? Promise.resolve(selection.pickup) : resolvePlaceCoords(storeQuery, { kind: 'store', signal }),
          selection.drop ? Promise.resolve(selection.drop) : resolvePlaceCoords(dropQuery, { kind: 'drop', signal })
        ]);
        if (closed || signal.aborted || !selection || selection.id !== orderId) return;
        let finalPickup = selection.pickup || resolvedPickup;
        let finalDrop = selection.drop || resolvedDrop;
        if (finalPickup && finalDrop && samePoint(finalPickup, finalDrop)) {
          if (!selection.drop) {
            finalDrop = [finalDrop[0] + 0.0032, finalDrop[1] - 0.0024];
          } else if (!selection.pickup) {
            finalPickup = [finalPickup[0] - 0.0032, finalPickup[1] + 0.0024];
          }
        }
        selection = {
          ...selection,
          approxPickup: !selection.pickup && Boolean(finalPickup),
          approxDrop: !selection.drop && Boolean(finalDrop),
          pickup: finalPickup,
          drop: finalDrop
        };
        requestedFit = true;
        updateNote();
        paint();
      } catch (_) {
        // Ignore aborted lookups.
      }
    }

    renderer.ready.then(loaded => {
      if (closed || !loaded) return;
      ({ map, api } = loaded);
      paint();
    });

    return {
      ready: renderer.ready,
      show(order, phase) {
        const rawPickup = order
          ? (point(order.pickup_lat, order.pickup_lng) || point(order.store_lat, order.store_lng))
          : null;
        const rawDrop = order
          ? (phase === 'dispatch'
            ? (point(order.area_lat, order.area_lng) || point(order.drop_lat, order.drop_lng))
            : (point(order.drop_lat, order.drop_lng) || point(order.area_lat, order.area_lng)))
          : null;
        const storeQuery = order ? [order.store, order.store_address].filter(Boolean).join(', ') : '';
        const dropQuery = order ? [
          order.delivery_pricing?.area,
          order.delivery_pricing?.barangay || order.barangay,
          order.address
        ].filter(Boolean).join(', ') : '';
        const storeLabel = order?.store || 'Store';
        const dropLabel = order
          ? (order.delivery_pricing?.area || order.delivery_pricing?.barangay || order.barangay ||
            (phase === 'dispatch' ? 'Order area' : (order.customer || order.customer_name || 'Customer')))
          : '';
        const next = order ? {
          id: order.id,
          phase,
          pickup: rawPickup,
          drop: rawDrop,
          approxPickup: false,
          approxDrop: false,
          storeQuery,
          dropQuery,
          storeLabel,
          dropLabel
        } : undefined;
        const sameId = selection?.id === next?.id;
        const samePhase = selection?.phase === next?.phase;
        if (!sameId || !samePhase ||
          JSON.stringify([selection?.pickup, selection?.drop]) !== JSON.stringify([next?.pickup, next?.drop])) {
          if (sameId && selection) {
            if (!next.pickup && selection.pickup) {
              next.pickup = selection.pickup;
              next.approxPickup = selection.approxPickup;
            }
            if (!next.drop && selection.drop) {
              next.drop = selection.drop;
              next.approxDrop = selection.approxDrop;
            }
          }
          if (!sameId) {
            requestedFit = true;
            routeSummary = '';
            lastRouteKey = '';
            lastRoutePath = null;
            geocodeAbort?.abort();
            routeAbort?.abort();
            clearTimeout(routeDebounce);
            if (map) {
              clearRoute(map);
              clearAreas(map);
            }
          } else if (!samePhase) {
            requestedFit = true;
            lastRouteKey = '';
          }
        }
        selection = next;
        updateNote();
        paint();
        if (next && (!next.pickup || !next.drop)) {
          void resolveMissingLocations(next.id);
        }
      },
      gps(lat, lng) {
        const next = point(lat, lng);
        if (next && !position) requestedFit = true;
        position = next;
        if (next && selection) lastRouteKey = '';
        paint();
      },
      panToRider() {
        const anchor = getMotorAnchor();
        if (map && anchor?.coords) map.panTo(anchor.coords);
      },
      getTarget() {
        if (!selection) return null;
        return ['transit', 'arrived'].includes(selection.phase)
          ? (selection.drop || selection.pickup)
          : (selection.pickup || selection.drop);
      },
      getPosition() {
        return position;
      },
      routeToTarget() {
        return runRoute(true);
      },
      close() {
        closed = true;
        clearTimeout(routeDebounce);
        geocodeAbort?.abort();
        routeAbort?.abort();
        cancelAnimationFrame(motion);
        stops.splice(0).forEach(marker => marker.remove());
        rider?.remove();
        renderer.close();
      }
    };
  }

  window.PapalitaRiderTripMap = { create };
})();
