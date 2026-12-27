/** @module LiquidGlass */

const svgUrl = (svg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);

/**
 * Displacement map without intrinsic size: the browser lays it out at the size of the
 * filtered element, so the px-based rim stays constant and one map fits every element.
 */
const displacementMap = (depth) => svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <style>.mix { mix-blend-mode: screen; }</style>
  <defs>
    <linearGradient id="Y" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#0F0"/><stop offset="1" stop-color="#000"/></linearGradient>
    <linearGradient id="X"><stop offset="0" stop-color="#F00"/><stop offset="1" stop-color="#000"/></linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="#808080"/>
  <g filter="blur(2px)">
    <rect width="100%" height="100%" fill="#000080"/>
    <rect width="100%" height="3" fill="#0F0" class="mix"/>
    <rect y="3" width="100%" style="height:calc(100% - 6px)" fill="url(#Y)" class="mix"/>
    <rect width="3" height="100%" fill="#F00" class="mix"/>
    <rect x="3" height="100%" style="width:calc(100% - 6px)" fill="url(#X)" class="mix"/>
    <rect x="${depth}" y="${depth}" style="width:calc(100% - ${2 * depth}px);height:calc(100% - ${2 * depth}px)" fill="#808080" rx="16" filter="blur(${depth}px)"/>
  </g>
</svg>`);

const displace = (scale) =>
  `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G"/>`;

const channel = (scale, rgb, result) =>
  `${displace(scale)}<feColorMatrix values="${rgb[0]} 0 0 0 0  0 ${rgb[1]} 0 0 0  0 0 ${rgb[2]} 0 0  0 0 0 1 0" result="${result}"/>`;

// Browsers parse one SVG document per distinct filter URL, which dominates the cost of the
// effect, so equal settings must yield the same URL.
const filterCache = new Map();
const NO_FILTER = { url: 'none', loaded: Promise.resolve() };

// Typed, so that CSS can transition blur changes. Throws if a second copy of this module runs.
try {
  CSS.registerProperty({ name: '--lg-blur', syntax: '<length>', inherits: true, initialValue: '2px' });
} catch {}

const nextFrame = () => new Promise(requestAnimationFrame);

/**
 * Displacement filter as { url, loaded }: a CSS url() and a promise for its decoded SVG.
 * Depends on the settings only, never on element size.
 */
function displacementFilter(depth, strength, chromatic) {
  const key = `${depth}:${strength}:${chromatic}`;
  let filter = filterCache.get(key);
  if (!filter) {
    // feImage must not get x/y/width/height: it then fills the filter region (the element box).
    const src = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg"><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
      <feImage preserveAspectRatio="none" href="${displacementMap(depth)}" result="map"/>
      ${chromatic
        ? channel(strength + chromatic * 2, [1, 0, 0], 'r')
          + channel(strength + chromatic, [0, 1, 0], 'g')
          + channel(strength, [0, 0, 1], 'b')
          + '<feBlend in="r" in2="g" mode="screen"/><feBlend in2="b" mode="screen"/>'
        : displace(strength)}
    </filter></svg>`);
    const img = new Image();
    img.src = src;
    filter = { url: `url('${src}#f')`, loaded: img.decode() };
    filter.loaded.catch(() => {}); // elements then stay frosted
    // ponytail: wholesale clear bounds memory when a setting is animated; use an LRU if that ever thrashes
    if (filterCache.size >= 256) filterCache.clear();
    filterCache.set(key, filter);
  }
  return filter;
}

/**
 * <liquid-glass> — advanced "liquid glass" container or link with proper displacement effects.
 * Acts like a normal <div> (default) or <a> when `href` is present.
 * Starts as frosted glass and fades to refracting glass once the filter has loaded. Browsers
 * that cannot refract stay frosted; WebKit's native glass is used where available (see the CSS).
 *
 * Attributes:
 * - href, target, rel, download → link semantics (like <a>)
 * - interactive (boolean) → when no href, adds button-like keyboard activation
 * - disabled (boolean) → sets aria-disabled and blocks interaction
 * - elevated (boolean) → stronger border/tint (visual only)
 * - strength (number) → displacement strength (default: 100)
 * - depth (number) → glass depth effect (default: 10)
 * - blur (number) → blur amount (default: 2)
 * - chromatic (number) → chromatic aberration amount (default: 0)
 *
 * Events:
 * - Standard 'click' bubbles from the host (prevented when disabled)
 *
 * Accessibility:
 * - Uses real <a> if href; else, if interactive, sets role=button + keyboard (Enter/Space).
 */
export class LiquidGlass extends HTMLElement {
  static get observedAttributes() {
    return ['href', 'target', 'rel', 'download', 'interactive', 'disabled', 'strength', 'depth', 'blur', 'chromatic'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open', delegatesFocus: true });
    this.shadowRoot.innerHTML = `
      <link rel="stylesheet" href="./liquid-glass.css">
      <div class="surface" part="surface"><slot></slot></div>
    `;
    this._surface = this.shadowRoot.querySelector('.surface');
    const link = this.shadowRoot.querySelector('link');
    this._styled = new Promise((done) => { link.onload = link.onerror = done; });
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onClick = this._onClick.bind(this);
    this._onMouseEnter = this._onMouseEnter.bind(this);
    this._onMouseLeave = this._onMouseLeave.bind(this);
    this._prev = {};
    
    // Compute support once per class, not per instance
    if (LiquidGlass._advSupported == null) {
      LiquidGlass._advSupported = this._supportsAdvancedFilters();
    }
    this._advSupported = LiquidGlass._advSupported;
  }

  connectedCallback() {
    this._upgrade();
    this._syncSurface();
    this.addEventListener('keydown', this._onKeyDown);
    this._surface.addEventListener('click', this._onClick);
    this._setupInteractionListeners();
    
    // Initial filter update
    this._updateFilter();
  }

  disconnectedCallback() {
    this.removeEventListener('keydown', this._onKeyDown);
    this._surface.removeEventListener('click', this._onClick);
    this._removeInteractionListeners();
  }

  attributeChangedCallback(name, oldValue, newValue) {
    this._syncSurface();
    if (['strength', 'depth', 'blur', 'chromatic'].includes(name)) {
      this._updateFilter();
    }
    if (['href', 'interactive', 'disabled'].includes(name)) {
      this._setupInteractionListeners();
    }
  }

  /** Swap inner element to <a> when href exists; otherwise <div>. */
  _syncSurface() {
    const needsAnchor = this.hasAttribute('href');
    const isAnchor = this._surface.tagName === 'A';

    if (needsAnchor && !isAnchor) {
      const a = document.createElement('a');
      a.className = this._surface.className; // keeps "ready"
      a.setAttribute('part', 'surface');
      a.append(...this._moveSlot());
      this._surface.replaceWith(a);
      this._surface = a;
      this._surface.addEventListener('click', this._onClick);
    } else if (!needsAnchor && isAnchor) {
      const d = document.createElement('div');
      d.className = this._surface.className;
      d.setAttribute('part', 'surface');
      d.append(...this._moveSlot());
      this._surface.replaceWith(d);
      this._surface = d;
      this._surface.addEventListener('click', this._onClick);
    }

    // Common attributes
    this._surface.tabIndex = -1; // host handles focus
    this.toggleAttribute('disabled', this.hasAttribute('disabled'));
    this._surface.setAttribute('aria-disabled', this.hasAttribute('disabled') ? 'true' : 'false');

    if (needsAnchor) {
      this._surface.href = this.getAttribute('href') || '';
      const t = this.getAttribute('target');
      if (t) this._surface.target = t;
      const rel = this.getAttribute('rel') || (t === '_blank' ? 'noopener noreferrer' : '');
      if (rel) this._surface.rel = rel;
      const dl = this.getAttribute('download');
      if (dl !== null) this._surface.setAttribute('download', dl === '' ? '' : dl);
      // Make the host focusable when linky.
      if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');
      this.removeAttribute('role');
    } else {
      // Div mode: optional button-like semantics
      const interactive = this.hasAttribute('interactive');
      if (interactive) {
        this.setAttribute('role', 'button');
        if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');
      } else {
        this.removeAttribute('role');
        if (!this.hasAttribute('tabindex')) this.removeAttribute('tabindex');
      }
    }
  }

  _onClick(ev) {
    if (this.hasAttribute('disabled')) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    // Forward click to host so consumers can listen on <liquid-glass>.
    if (ev.target !== this) this.dispatchEvent(new MouseEvent('click', ev));
  }

  _onKeyDown(ev) {
    if (this.hasAttribute('disabled')) return;
    // Button-like activation when interactive and no href
    if (!this.hasAttribute('href') && this.hasAttribute('interactive')) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        this._surface.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      }
    }
    // When href is set, Enter activation is handled natively by the <a> in shadow (host has focus).
    if (this.hasAttribute('href') && ev.key === 'Enter') {
      ev.preventDefault();
      this._surface.click();
    }
  }

  _moveSlot() {
    const slot = this.shadowRoot.querySelector('slot');
    return slot ? [slot] : [];
  }

  /** Check if element should have interactive states */
  _isInteractive() {
    return (this.hasAttribute('href') || this.hasAttribute('interactive')) && !this.hasAttribute('disabled');
  }

  /** Setup interaction listeners only for interactive elements */
  _setupInteractionListeners() {
    this._removeInteractionListeners();
    // Only add hover effects for interactive elements
    if (this._isInteractive()) {
      this.addEventListener('mouseenter', this._onMouseEnter);
      this.addEventListener('mouseleave', this._onMouseLeave);
    }
  }

  /** Remove interaction listeners */
  _removeInteractionListeners() {
    this.removeEventListener('mouseenter', this._onMouseEnter);
    this.removeEventListener('mouseleave', this._onMouseLeave);
  }

  /** Handle mouse enter - apply Liquid Glass hover state */
  _onMouseEnter() {
    if (!this._isInteractive()) return;
    this.style.setProperty('--lg-opacity', '1');
    this.style.setProperty('--lg-scale', '1.02');
  }

  /** Handle mouse leave - reset to default state */
  _onMouseLeave() {
    if (!this._isInteractive()) return;
    this.style.setProperty('--lg-opacity', '0.85');
    this.style.setProperty('--lg-scale', '1');
  }

  _upgrade() {
    // ensure boolean attributes reflect properties if you later add props
  }

  /** Get attribute value as number with default */
  _getNumberAttribute(name, defaultValue) {
    const value = this.getAttribute(name);
    return value ? parseFloat(value) : defaultValue;
  }

  /** Check if advanced SVG filters are supported - compute once per class */
  _supportsAdvancedFilters() {
    try {
      // Only Chromium refracts. WebKit accepts url() here too, so CSS.supports alone is not enough
      return /Chrom(e|ium)\//.test(navigator.userAgent) && CSS.supports('backdrop-filter', 'url(#x)');
    } catch {
      return false;
    }
  }

  /** Update the filter based on current attributes; size changes need no work */
  _updateFilter() {
    if (!this.isConnected) return; // connectedCallback runs it

    const depth = this._getNumberAttribute('depth', 10);
    const strength = this._getNumberAttribute('strength', 100);
    const chromatic = this._getNumberAttribute('chromatic', 0);
    const blur = this._getNumberAttribute('blur', 2);

    // Only touch CSS if changed
    if (this._prev.blur !== blur) {
      this.style.setProperty('--lg-blur', `${blur}px`);
    }

    // Set default interactive state only for interactive elements
    if (this._isInteractive()) {
      this.style.setProperty('--lg-opacity', '0.85');
      this.style.setProperty('--lg-scale', '1');
    } else {
      // Remove any state properties for non-interactive elements
      this.style.removeProperty('--lg-opacity');
      this.style.removeProperty('--lg-scale');
    }

    if (this._advSupported) {
      const filter = strength > 0 || chromatic > 0
        ? displacementFilter(depth, strength, chromatic)
        : NO_FILTER;
      if (this._prev.filter?.url !== filter.url) this._showGlass(filter);
      this._prev.filter = filter;
    }
    this._prev.blur = blur;
  }

  /** Fade to frosted glass if needed, swap the filter unseen, then fade to clear glass */
  async _showGlass(filter) {
    const isStale = () => this._target !== filter;
    this._target = filter;
    this._surface.classList.remove('ready');
    const fades = this._surface.getAnimations({ subtree: true }).filter((a) => a.transitionProperty === 'opacity');
    await Promise.allSettled([this._styled, ...fades.map((a) => a.finished)]);
    if (isStale()) return;
    this.style.setProperty('--lg-filter', filter.url);
    try {
      await filter.loaded;
    } catch {
      return; // stay frosted
    }
    // Paint the frosted state with the new filter once, so the fade has a start and no gap
    await nextFrame();
    await nextFrame();
    if (!isStale()) this._surface.classList.add('ready');
  }
}

// Define once
if (!customElements.get('liquid-glass')) {
  customElements.define('liquid-glass', LiquidGlass);
}
