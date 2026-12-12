import { useState } from 'react'
import './scene.css'

function NightSky() {
  return (
    <g>
      <radialGradient id="moonlight">
        <stop stopColor="#bbebff" stopOpacity=".55" />
        <stop offset="1" stopColor="#94cdff" stopOpacity="0" />
      </radialGradient>
      <g stroke="#daf4ff" strokeLinecap="round">
        <path opacity=".68" strokeWidth="1.6"
          d="M212 62h.1M260 26h.1M282 54h.1M303 38h.1M325 52h.1M356 24h.1M388 59h.1M407 30h.1M425 83h.1M466 21h.1M554 54h.1M575 28h.1M593 48h.1M611 16h.1" />
        <path strokeWidth="2.5" d="M299 19h.1M345 72h.1M409 57h.1M443 41h.1M492 26h.1M566 74h.1M589 14h.1" />
      </g>
      <g className="meteor" strokeLinecap="round">
        <path d="M445 18l-40 16" stroke="#c7edff" opacity=".48" />
        <circle cx="405" cy="34" r="1.7" fill="#f6ffff" />
      </g>
      <path fill="#e1faff" d="M361 37l1.5 6 5 1-5 1-1.5 6-1.5-6-5-1 5-1ZM459 54l1 5 4 1-4 1-1 5-1-5-4-1 4-1Z" />
      <circle cx="507" cy="76" r="76" fill="url(#moonlight)" />
      <path d="M512 54A23 23 0 1 0 526 88A24 24 0 0 1 512 54Z" fill="#fff6ce" />
    </g>
  )
}

export type Theme = { night: boolean; toggle: () => void }
type Signal = 'clear' | 'stop' | 'caution'

function TrackSignal({ signal }: { signal: Signal }) {
  const lights = { stop: '#ff5134', caution: '#ffbf32', clear: '#60ffa8' }
  return (
    <g transform="translate(545 112)">
      <path d="M0 38V94" stroke="#0a2330" strokeWidth="6" />
      <path d="M1.5 38V94" stroke="#8daca4" strokeWidth="1.5" />
      <path fill="#112c35" d="M-10 93V88H-6V82H6V88H10V93Z" />
      <rect x="-11" y="-7" width="22" height="54" rx="10" fill="#0a1c2a" stroke="#a1bec0" />
      {Object.entries(lights).map(([name, color], i) => (
        <g key={name} transform={'translate(0 ' + (i * 15 + 5) + ')'}>
          <circle r="6" fill="#294254" stroke="#061822" />
          {signal === name && (
            <g fill={color}>
              <circle r="16" className="halo" opacity=".22" />
              <circle r="5.6" />
              <circle r="2.5" fill="#fff" opacity=".75" />
            </g>
          )}
        </g>
      ))}
    </g>
  )
}

// A side view of a narrow-gauge steam train in the San Juans.
// The camera follows the engine. Move the bridge one span per cycle.
export function RailScene({ theme, signal = 'caution' }: { theme?: Theme; signal?: Signal }) {
  const [paused, setPaused] = useState(false)
  const [localNight, setLocalNight] = useState(false)
  const night = theme?.night ?? localNight
  const switchScene = night ? 'Show daytime train' : 'Show nighttime train'
  return (
    <div data-signal={signal} className={'scene' + (paused ? ' paused' : '') + (night ? ' night' : '')}>
      <svg className="panorama" viewBox="0 0 620 280" aria-hidden="true" preserveAspectRatio="xMaxYMax slice">
        <defs>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor={night ? '#081831' : '#167076'} />
            <stop offset=".43" stopColor={night ? '#284779' : '#8ec0ac'} />
            <stop offset=".73" stopColor={night ? '#947694' : '#fde6b2'} />
          </linearGradient>
          <linearGradient id="mist">
            <stop stopColor={night ? '#12233d' : '#0d3038'} />
            <stop offset=".45" stopColor={night ? '#12233d' : '#0d3038'} stopOpacity="0" />
          </linearGradient>
          <linearGradient id="beam">
            <stop stopColor="#ffe196" stopOpacity={night ? 1 : .75} />
            <stop offset="1" stopColor="#ffe196" stopOpacity="0" />
          </linearGradient>
          <g id="pine">
            <path d="M0 0-6 17-3 16-9 26-5 25-12 38-1 36V43H1V36L12 38 5 25 9 26 3 16 6 17Z" />
          </g>
          <g id="grove">
            <use href="#pine" transform="translate(0 15) scale(.74)" />
            <use href="#pine" transform="translate(12 2) scale(1.18)" />
            <use href="#pine" transform="translate(26 22) scale(.65)" />
            <use href="#pine" transform="translate(38 10)" />
            <use href="#pine" transform="translate(51 6) scale(1.16)" />
          </g>
          <pattern id="truss" width="82" height="83" patternUnits="userSpaceOnUse" y="205">
            <path d="M0 0 41 46 82 0M0 0V83M82 0V83M0 46H82M41 46 0 83M41 46 82 83"
              stroke="#0a2933" strokeWidth="5" fill="none" />
            <path d="M0 0 41 45 82 0" fill="none" stroke="#407676" strokeWidth="1.4" />
          </pattern>
          <pattern id="windows" width="14" height="26" patternUnits="userSpaceOnUse" y="167">
            <rect width="10" height="16" x="2" y="3" rx="1" fill={night ? '#fff3a9' : '#ffd27d'} />
            <path d="M2 7H12M7 3V19" stroke="#905b31" />
          </pattern>
          <g id="wheel">
            <circle r="11" fill="#102833" stroke="#d2b686" strokeWidth="1.6" />
            <g className="spokes">
              <path d="M-10 0H10M0-10V10M-7-7 7 7M7-7-7 7" stroke="#69908d" strokeWidth="2" />
              <circle r="3" fill="#e4b064" />
            </g>
          </g>
          <g id="coach">
            <rect x="1" y="165" width="118" height="30" fill="#a7522e" />
            <path d="M-3 165Q-3 158 7 158H113Q123 158 123 165Z" fill="#092b36" />
            <path d="M4 160H116M1 167H119M1 189H119" stroke="#f6b655" strokeWidth="2" />
            <rect x="4" y="168" width="112" height="19" fill="url(#windows)" />
            <path d="M0 195H129" stroke="#0c2934" strokeWidth="5" />
            {[12, 24, 96, 108].map(x => <circle key={x} cx={x} cy="198" r="6" fill="#081d26" />)}
          </g>
        </defs>
        <path d="M0 0H620V280H0Z" fill="url(#sky)" />
        {night ? <NightSky /> : (
          <g>
            <circle cx="462" cy="105" r="55" fill="#ffe3a1" />
            <g fill="none" stroke="#ffdf99" opacity=".52">
              <circle cx="462" cy="105" r="63" />
              <circle cx="462" cy="105" r="75" strokeDasharray="1 5" strokeWidth="2" />
            </g>
          </g>
        )}
        <g stroke="#cbe7d3" fill="none" strokeLinecap="round" opacity={night ? .22 : .68}>
          <path className="clouds" d="M180 46H310L277 44 254 40H232L209 45M507 83H597L573 80H550L542 83M355 69H425L400 67H379" />
          <path d="M379 37h6m-3-3v6m158-16h6m-3-3v6m-226 4h4m-2-2v4" />
        </g>
        <path fill={night ? '#546598' : '#5a9993'} d="M0 138 154 48 190 95 218 76 299 138 369 82 409 116 468 93 514 125 607 53 620 90V280H0Z" />
        <path fill={night ? '#334c79' : '#336f73'} d="M0 174 165 92 212 116 294 54 317 76 328 74 414 145 437 132 472 160 547 91 564 95 608 48 630 68V280H0Z" />
        <path fill={night ? '#a7caea' : '#c1dbc6'} d="M242 94 294 54 317 76 328 74 369 108 329 85 334 96 299 75 280 100 284 79ZM518 118 547 91 564 95 608 48 629 68 606 61 586 91 589 78 566 107 551 99Z" />
        <path fill={night ? '#1b3658' : '#235760'} d="m0 123 174-50 99 81 50-40 73 51 49-20 45 27 130-75v183H0Z" />
        <g fill={night ? '#102744' : '#194751'}>
          {Array.from({ length: 11 }, (_, i) => (
            <use key={i} href="#grove" x={i * 60} y={[124, 118, 111, 127, 145, 152, 160, 167, 153, 135, 111][i]} />
          ))}
          <path d="M0 150 190 151 376 196 523 175 620 143V280H0Z" />
        </g>
        <path fill={night ? '#45628c' : '#578985'} d="M0 187 249 200 389 242 620 165V280H0Z" />
        <path fill={night ? '#273d68' : '#315f64'} d="M0 216 253 216 417 264 620 199V280H0Z" />
        <g className="bridge">
          <rect x="0" y="205" width="710" height="80" fill="url(#truss)" />
        </g>
        <path d="M0 203H620" stroke="#ffd691" strokeWidth="2" />
        <path d="M0 207H620" stroke="#092733" strokeWidth="7" />
        <g className="train">
          <use href="#coach" x="1" />
          <use href="#coach" x="130" />
          <path fill="#102831" d="M256 191H484V197H256ZM263 167H333V190H263Z" />
          <path fill="#bd6a37" d="M263 169H331V186H263Z" />
          <path d="M266 172H328V183H266Z" fill="none" stroke="#ffbd62" />
          <path d="M263 167 272 159 286 162 295 157 309 161 320 159 328 167Z" fill="#0a2430" />
          {[276, 291, 312, 326, 460, 475].map(x => <circle key={x} cx={x} cy="197" r="6" fill="#0c222b" />)}
          <path fill="#0c2834" d="M337 145H385V189H337ZM385 158H468Q476 160 476 174T468 188H385Z" />
          <path fill="#ea9944" d="M338 148H382V184H338Z" />
          <path d="M343 152H356V166H343ZM360 152H376V166H360Z" fill="#163844" />
          <path d="M346 153H355V165H346ZM363 153H375V165H363Z" fill={night ? '#fff5bc' : '#ffdc84'} />
          <path d="M331 146 335 139H384L390 146Z" fill="#0c2631" />
          <path d="M335 139H384M333 184H473" stroke="#ffca70" strokeWidth="2.3" />
          <text x="360" y="180" fill="#47281c" textAnchor="middle" fontSize="12" fontWeight="bold">44</text>
          <path d="M393 160V152Q393 142 406 146Q411 147 411 153V160M422 160V151Q422 141 434 145L438 151V160M450 159V140L444 128H469L463 140V159" fill="#0b2531" />
          <path d="M445 128H468M450 141H463M390 164H459M405 159V181M434 159V181M457 159V181" stroke="#df9653" strokeWidth="2.4" />
          <path d="M474 184 496 202H474Z" fill="#a85631" />
          <path d={night ? 'M483 169 620 131V201Z' : 'M483 169 614 144V195Z'} fill="url(#beam)" />
          <circle cx="478" cy="169" r="6" fill="#0b2732" />
          <circle cx="480" cy="169" r="4" fill="#ffe99b" />
          {[356, 381, 406, 431].map(x => <use key={x} href="#wheel" x={x} y="192" />)}
          <path className="rod" d="M356 192H431" stroke="#f3ce89" strokeWidth="3" strokeLinecap="round" />
          <g fill={night ? '#b1c9e3' : '#f9f4d9'}>
            {[0, 1, 2, 3, 4, 5].map(i => (
              <circle key={i} className="steam" cx="457" cy="125" r="8" />
            ))}
          </g>
        </g>
        <g fill={night ? '#06172d' : '#0a2731'}>
          <path d="M0 199 278 280H0ZM620 174 455 280H620Z" />
          <use href="#grove" transform="translate(95 174) scale(2.3)" />
          <use href="#grove" transform="translate(185 219) scale(1.52)" />
          <use href="#grove" transform="translate(527 191) scale(1.6)" />
          <use href="#pine" transform="translate(610 102) scale(3.8)" />
          <use href="#pine" transform="translate(582 156) scale(2.5)" />
        </g>
        <TrackSignal signal={signal} />
        <path d="M0 0H620V280H0Z" fill="url(#mist)" />
      </svg>
      <div className="scene-controls">
        <button type="button" aria-label={switchScene} title={night ? 'Switch to day mode' : 'Switch to night mode'} onClick={theme?.toggle ?? (() => setLocalNight(!night))}>
          <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"
            fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            {night ? (
              <>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2V4M12 20V22M2 12H4M20 12H22M5 5 6.5 6.5M17.5 17.5 19 19M5 19 6.5 17.5M17.5 6.5 19 5" />
              </>
            ) : <path d="M20 15A9 9 0 0 1 9 4A9 9 0 1 0 20 15Z" />}
          </svg>
        </button>
        <button type="button" className="motion" aria-label={paused ? 'Play train animation' : 'Pause train animation'}
          onClick={() => setPaused(!paused)}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d={paused ? 'M4 2 14 8 4 14Z' : 'M3 2H7V14H3ZM9 2H13V14H9Z'} />
          </svg>
        </button>
      </div>
    </div>
  )
}
