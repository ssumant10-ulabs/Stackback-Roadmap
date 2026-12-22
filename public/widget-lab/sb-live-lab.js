/* Widget lab: the live Add-On Bundle widget, not a drawing of it.
 *
 * Loads StackBack's own storefront bundle (public/widget-lab/sb-live, synced from a store by
 * scripts/sync-sb-live.sh) and answers the three calls it makes to the app proxy with the lab's
 * settings: widget-config (colours, labels, plan picker style), product-fragment (the product,
 * its variants and the mix-and-match bundle with the add-on products and plans) and
 * tax-estimate. The add-ons are the products of a collection the lab loads, so a merchant sees
 * their own range, the way the widget shows it on their product page.
 *
 * Called by pdp.js as SBLIVE.boot(cfg, L, done): cfg is the lab's widget config (product,
 * tokens, settings, where it sits), L the raw lab settings from the link. */
(function () {
  'use strict';
  var BASE = '/widget-lab/sb-live/';
  var CODES = { '₹': 'INR', '$': 'USD', '€': 'EUR', '£': 'GBP', 'A$': 'AUD', 'C$': 'CAD', 'AED ': 'AED', 'S$': 'SGD', 'NZ$': 'NZD' };
  var gid = function (id) { return 'gid://shopify/ProductVariant/' + id; };
  var dec = function (n) { return (Math.round(Number(n) * 100) / 100).toFixed(2); };

  /* One bundle member, shaped like the app's product-fragment: the shown variant, every
     sibling variant and the option names the widget's variant picker reads. */
  function member(p, serial) {
    var v0 = p.variants.filter(function (v) { return v.available; })[0] || p.variants[0];
    var name = p.option || 'Title';
    /* Shopify names the only variant of a one-variant product "Default Title": no variant line. */
    var plain = p.variants.length === 1 && /^default title$/i.test(v0.title);
    return {
      productId: String(p.pid || serial), productHandle: p.handle || 'p' + serial, productVariantId: gid(v0.id),
      productTitle: p.title, variantOptions: plain ? [] : [{ name: name, value: v0.title }], productImage: v0.image || p.image || '',
      variantPrice: dec(v0.price), available: v0.available, sellable: v0.available, quantity: 1, serialNumber: serial,
      required: true, group: null, display_only: false, dummy_variant_id: null,
      optionLevels: plain ? [] : [{ name: name, position: 0, values: p.variants.map(function (v) { return v.title; }) }],
      siblings: p.variants.map(function (v) {
        return { id: gid(v.id), price: dec(v.price), available: v.available, sellable: v.available, options: plain ? [] : [v.title], image: v.image || p.image || '' };
      })
    };
  }

  /* The lab's plans as the app's payment options: three schedules, each with the lab's own
     discount for that frequency, in the payment types the lab offers. */
  function plans(L) {
    var d = L.d || {}, pm = (L.pm && L.pm.length ? L.pm : ['prepaid', 'ppd']);
    var pre = pm.indexOf('prepaid') >= 0, ad = pm.indexOf('ppd') >= 0 || pm.indexOf('autopay') >= 0 || pm.indexOf('payg') >= 0;
    var off = function (k, dflt) { var v = +d[k]; return d[k] !== undefined && d[k] !== '' && isFinite(v) ? v : dflt; };
    return [
      { t: '3 month plan', f: { value: 2, unit: 'weeks' }, n: 6, k: '2w', dflt: 5 },
      { t: '6 month plan', f: { value: 1, unit: 'months' }, n: 6, k: '1m', dflt: 10 },
      { t: '12 month plan', f: { value: 2, unit: 'months' }, n: 6, k: '2m', dflt: 15 }
    ].map(function (p, i) {
      return { optionCode: 1001 + i, sortOrder: i, title: p.t, per_delivery_label: '', planFreq: p.f, planDuration: p.n,
        plan_type: false, duration_min: p.n, duration_max: 12, discount: { type: 'percentage', value: off(p.k, p.dflt) },
        subtype: pre ? 'prepaid' : 'auto_debit', subtype_config: { prepaid: pre, pay_as_you_go: false, auto_debit: ad },
        freebies: [], orderIndex: i };
    });
  }

  function textOn(hex) {
    var h = String(hex || '').toLowerCase();
    return h === '#ffffff' || h === '#fff' ? 'white' : h === '#111111' || h === '#000000' ? 'black' : 'auto';
  }

  function settings(cfg, L) {
    var T = cfg.tokens || {}, WS = cfg.settings || {}, AB = L.ab || {};
    var pm = L.pm && L.pm.length ? L.pm : ['prepaid', 'ppd'];
    var fs = +WS.fontScale;
    var r = T.radius != null && T.radius !== '' ? +T.radius : 12;
    var corners = { 0: 'Sharp', 12: 'Semi', 20: 'Rounded' }[r] || 'Custom';
    return {
      corners: corners, corners_custom_pct: corners === 'Custom' ? r : undefined,
      font_size: fs && fs !== 100 ? 'Custom' : 'Medium', font_size_custom_pct: fs && fs !== 100 ? Math.max(0, Math.min(100, fs - 50)) : undefined,
      font_family: T.font || 'theme', promo_line: WS.promo || '',
      Brand_Primary: T.primary, brand_primary_text: textOn(T.onPrimary), Brand_Secondary: T.secondary, Brand_Accent: T.accent,
      Product_Tile: T.tileText, Product_Tile_Background: T.tile, Widget_Background: T.bg,
      surface_style: 'Stroke', style_variant: AB.style || 'Dropdown', hide_branding: !!WS.noBrand,
      /* "Opens on": Buy single is the widget's One Time Purchase card, Bundle its add-on card. */
      default_intent: L.def === 'sub' ? 'bundle' : 'onetime',
      default_payment_mode: pm.indexOf('prepaid') >= 0 ? 'prepaid' : 'auto_debit',
      show_pay_toggle: true, show_one_time_purchase: !WS.noOneTime, show_one_time_option: true,
      hide_free_shipping_line: !!WS.noShipLine, show_base_product: true, base_qty_selector: true, base_qty_allow_zero: false,
      show_all_products: false, show_option_title: false, hide_save_labels: false, show_price_decimals: false,
      tab_label_bundle: AB.label || '', tab_label_subscribe: '', tab_discount_format: 'percentage',
      progress_bar_version: 'Version 1', schedule_text_format: 'cadence', group_bundle_variants: true,
      direct_checkout: false, tier_unit_label: '', subscribe_button_text: '', compare_at_shipping_price: 0,
      diwali_theme: false, diwali_gift: false, diwali_gift_card: false
    };
  }

  /* The app proxy, answered here: nothing leaves the page, and a click on ADD or Subscribe
     reaches a cart that accepts it and does nothing. */
  function stub(widgetConfig, fragment) {
    var real = window.fetch.bind(window);
    var res = function (body, type) { return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': type } })); };
    var json = function (o) { return res(JSON.stringify(o), 'application/json'); };
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var path = url;
      try { path = new URL(url, location.href).pathname; } catch (e) { /* keep the raw string */ }
      if (path.indexOf('/apps/stackback-portal/') === 0) {
        if (path.indexOf('/api/widget-config') > 0) return json(widgetConfig);
        if (path.indexOf('/product-fragment') > 0) return res(fragment, 'text/html');
        if (path.indexOf('/tax-estimate') > 0) return json({ success: true, estimatedTax: 0 });
        return json({});
      }
      if (/^\/cart(\/|\.js)/.test(path)) return json({ token: 'lab', items: [], item_count: 0, total_price: 0 });
      return real(input, init);
    };
  }

  function addons(L, cb) {
    if (!L.ac) return cb(null);
    var key = 'sbw-lab-ac:' + L.ac, hit = null;
    try { hit = JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (e) { /* storage blocked */ }
    if (hit) return cb(hit);
    fetch('/api/lp-lab/collection?full=1&url=' + encodeURIComponent(L.ac)).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok) { try { sessionStorage.setItem(key, JSON.stringify(j)); } catch (e) { /* too big to cache */ } }
      cb(j);
    }).catch(function () { cb({ ok: false, error: 'Could not reach the collection loader.' }); });
  }

  function boot(cfg, L, done) {
    addons(L, function (coll) {
      var P = cfg.product, AB = L.ab || {};
      var sym = cfg.currency || '₹', code = CODES[sym] || 'INR';
      var mainHandle = '';
      try { mainHandle = ((L.src && L.src.u && new URL(L.src.u).pathname.match(/\/products\/([^/?#]+)/)) || [])[1] || ''; } catch (e) { /* sample page */ }
      /* The main product as the collection lists it (its real variant ids and prices), or as
         read from its page. */
      var inColl = coll && coll.ok && mainHandle ? (coll.products || []).filter(function (p) { return p.handle === mainHandle; })[0] : null;
      var main = inColl ? { title: inColl.title, handle: inColl.handle, image: inColl.image || P.image, option: inColl.option, variants: inColl.variants }
        : { title: P.title, handle: mainHandle || 'lab-product', image: P.image, option: 'Variant',
          variants: P.variants.map(function (v, i) { return { id: 910000000000 + i, title: v.name, price: +v.price, compare: v.compareAt, available: true, image: v.image || P.image }; }) };
      var list;
      if (coll && coll.ok) {
        list = (coll.products || []).filter(function (p) { return p.handle !== mainHandle; }).slice(0, 250);
      } else {
        /* No collection yet: the sample range, so the widget still shows its add-on list. */
        list = (cfg.catalog || []).map(function (c, i) {
          return { title: c.title, handle: c.id, image: c.image, option: 'Title', variants: [{ id: 920000000000 + i, title: 'Default Title', price: c.price, available: true, image: c.image }] };
        });
      }
      var products = [member(main, 1)].concat(list.map(function (p, i) { return member(p, i + 2); }));
      var max = Math.max(2, +AB.max || 10), off = isFinite(+AB.off) && AB.off !== '' && AB.off != null ? +AB.off : 10;
      var bundle = {
        active: true, show_on_pdp: true, is_flash_sale_bundle: false, bundleId: 1, bundle_code: 1001, title: 'Add-ons',
        bundle_type: 'mix_and_match',
        bundle_config: { tiers: null, tier_basis: 'quantity', max_products: max, min_products: 1, pricing_type: 'percentage_off',
          static_price: null, percentage_off: String(off), dummy_product_id: null, dummy_discount: null, option_discounts: {}, custom_checkout_active: true },
        shipping: { type: 'static', countries: [{ code: 'IN', name: 'India', provinces: [] }],
          static_rates: [{ id: 'free', name: 'Free Shipping', price: 0, conditions: { min_value: 0, max_value: 999999 } }] },
        products: products, payment_options: plans(L)
      };
      var po = {};
      main.variants.forEach(function (v, i) {
        po[v.id] = { variant: { id: v.id, price: v.price, title: v.title, serialNumber: String(i + 1).padStart(3, '0') },
          dummyVariants: null, shipping: null, subscriptions: [], bundles: [bundle] };
      });
      var v0 = main.variants[0];
      var product = { handle: main.handle, productId: 1, title: main.title, price: v0.price, compareAtPrice: v0.compare || null,
        image: main.image, variantId: v0.id, moneyFormat: sym + '{{amount_no_decimals}}', currency: code, taxesIncluded: false, localeCountry: 'IN',
        options: [{ name: 'Variant', values: main.variants.map(function (v) { return v.title; }) }],
        variants: main.variants.map(function (v) { return { id: v.id, title: v.title, price: v.price, compare_at_price: v.compare || null, available: true, option1: v.title, option2: null, option3: null }; }) };
      var safe = function (o) { return JSON.stringify(o).replace(/</g, '\\u003c'); };
      var fragment = '<script type="application/json" class="drawer-product-data">' + safe(product) + '</script>' +
        '<script type="application/json" class="drawer-purchase-options">' + safe(po) + '</script>';
      var widgetConfig = { success: true, hasCancellationPolicy: false, widgets: [{ widgetId: 1, templateKey: 'addon-bundle', category: 'bundle-mix-and-match',
        settings: { widget_settings: settings(cfg, L) }, appliesTo: { subscriptions: false, bundle_types: ['mix_and_match'], onetime: false },
        activatedEntities: { subscribeCodes: [], bundleCodes: [1001] } }] };
      stub(widgetConfig, fragment);

      /* Where the lab puts any widget, and the theme's buy controls the live widget hides
         while the shopper is on Subscribe & Save. */
      var pdp = cfg.pdp || {};
      var host = document.createElement('div'); host.id = 'sbw-host';
      var anchor = (pdp.anchor && document.querySelector(pdp.anchor)) || document.querySelector('form[action*="/cart/add"]');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(host, pdp.position === 'after' ? anchor.nextSibling : anchor);
      else document.body.insertBefore(host, document.body.firstChild);
      if (anchor && anchor.parentNode && /flex|grid/.test(getComputedStyle(anchor.parentNode).display)) {
        host.style.order = getComputedStyle(anchor).order; host.style.flex = '0 0 100%'; host.style.width = '100%';
      }
      (pdp.hideOnSubscribe || []).forEach(function (sel) {
        document.querySelectorAll(sel).forEach(function (n) { if (!host.contains(n) && !n.contains(host)) n.classList.add('sb-hide-on-subscribe', 'sb-hide-on-bundle'); });
      });
      /* The widget takes its variant from the theme's id field and data-variant-id markers.
         On a copied page those carry the store's ids, so they are renamed: the lab's variant
         picker drives the widget instead (variant:change below). */
      document.querySelectorAll('input[name="id"], select[name="id"]').forEach(function (n) { if (!host.contains(n)) n.setAttribute('name', 'sb-lab-id'); });
      document.querySelectorAll('[data-variant-id]').forEach(function (n) { if (!host.contains(n)) { n.setAttribute('data-sb-lab-variant', n.getAttribute('data-variant-id')); n.removeAttribute('data-variant-id'); } });
      var mount = document.createElement('div');
      mount.setAttribute('data-sb-widget', '');
      mount.dataset.category = 'bundle-mix-and-match';
      mount.dataset.productHandle = main.handle;
      mount.dataset.variantId = String(v0.id);
      mount.dataset.productPrice = String(v0.price);
      mount.dataset.currency = code;
      mount.dataset.moneyFormat = sym + '{{amount_no_decimals}}';
      host.appendChild(mount);
      /* The widget's buttons are typeless: inside a form they would submit it. */
      host.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('button:not([type])'); if (b) b.type = 'button'; }, true);

      /* A size picked on the page moves the widget to that variant, as the theme's own
         variant events do on a live store. */
      var vt = pdp.variantTiles;
      if (vt) document.addEventListener('click', function (e) {
        var el = e.target.closest && e.target.closest(vt.selector); if (!el || host.contains(el)) return;
        var name = el.getAttribute(vt.attr);
        var v = main.variants.filter(function (x) { return x.title === name; })[0] || main.variants[P.variants.map(function (x) { return x.name; }).indexOf(name)];
        if (v) document.dispatchEvent(new CustomEvent('variant:change', { detail: { variantId: v.id } }));
      });

      ['portal-assets.css', 'portal-assets2.css', 'portal-assets3.css'].forEach(function (f) {
        var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = BASE + f; document.head.appendChild(l);
      });
      var s = document.createElement('script'); s.type = 'module'; s.src = BASE + 'portal-blocks.js';
      s.onload = function () { done && done(host, coll); };
      s.onerror = function () { done && done(null, { ok: false, error: 'The live widget could not be loaded.' }); };
      document.body.appendChild(s);
    });
  }

  window.SBLIVE = { boot: boot };
})();
