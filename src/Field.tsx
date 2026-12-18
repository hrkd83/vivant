import { memo } from 'react'

// Environmental artwork only. Agent cells live in the interactive layer above the floor.
export const Field = memo(function Field({ hub }: { hub: boolean }) {
  return (
    <svg
      className="field"
      viewBox="-440 -162 880 324"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <pattern id="mesh" width="74" height="72" patternUnits="userSpaceOnUse" x="-37" y="-24">
          <path
            d="M37 1 73 12.5v23L37 47 1 35.5v-23Z M0 37l36 11.5v23L0 83 M74 37 38 48.5v23L74 83 M0 11l36-11.5M74 11 38-.5"
            stroke="#426cb2"
            strokeOpacity=".38"
            strokeWidth=".8"
          />
          <path d="m37 2 35 11v22L37 46 2 35V13Z" fill="#3562bb" fillOpacity=".045" />
          <circle cx="37" cy="0" r="1.2" fill="#608ad1" opacity=".65" />
        </pattern>
        <radialGradient id="falloff" r=".58">
          <stop stopColor="white" />
          <stop offset=".58" stopColor="white" stopOpacity=".9" />
          <stop offset="1" stopColor="white" stopOpacity=".04" />
        </radialGradient>
        <mask id="fading">
          <rect x="-440" y="-162" width="880" height="324" fill="url(#falloff)" />
        </mask>
        <linearGradient id="core-metal">
          <stop stopColor="#173775" />
          <stop offset=".045" stopColor="#4784dc" />
          <stop offset=".08" stopColor="#224f97" />
          <stop offset=".48" stopColor="#102864" />
          <stop offset=".5" stopColor="#3267bf" />
          <stop offset=".52" stopColor="#193b8a" />
          <stop offset=".96" stopColor="#112758" />
          <stop offset="1" stopColor="#4072db" />
        </linearGradient>
        <linearGradient id="core-glass" x2=".9" y2=".9">
          <stop stopColor="#5297ff" />
          <stop offset=".4" stopColor="#153f8e" />
          <stop offset=".83" stopColor="#0c2a70" />
          <stop offset="1" stopColor="#496bf2" />
        </linearGradient>
        <linearGradient id="light-edge">
          <stop stopColor="#4081ff" />
          <stop offset=".22" stopColor="#adfaff" />
          <stop offset=".64" stopColor="#48c7ff" />
          <stop offset="1" stopColor="#8170ff" />
        </linearGradient>
        <linearGradient id="beam" x2="0" y2="1">
          <stop stopColor="#4eadff" stopOpacity="0" />
          <stop offset="1" stopColor="#3584ff" stopOpacity=".48" />
        </linearGradient>
        <radialGradient id="aura">
          <stop stopColor="#04b2ff" stopOpacity=".8" />
          <stop offset=".43" stopColor="#215fff" stopOpacity=".39" />
          <stop offset="1" stopColor="#2754fc" stopOpacity="0" />
        </radialGradient>
        <path
          id="plate"
          d="M-86 -19 Q-86 -22 -80 -24 L-6 -45 Q0 -47 6 -45 L80 -24 Q86 -22 86 -19 L86 19 Q86 22 80 24 L6 45 Q0 47 -6 45 L-80 24 Q-86 22 -86 19Z"
        />
        <g id="layer">
          <path
            d="M-86 0H86V30 Q86 33 80 35 L6 56 Q0 58 -6 56 L-80 35 Q-86 33 -86 30Z"
            fill="url(#core-metal)"
            stroke="#5787ef"
            strokeWidth=".8"
          />
          <use href="#plate" fill="url(#core-glass)" stroke="url(#light-edge)" strokeWidth="1.6" />
        </g>
        <g id="trace">
          <path
            d="M92 -17l55 -18 37 12 111 -36 73 24 75 -24 M92 21l92 30 76 -24 33 11 43 -14 78 26 M58 -36l90 -30V-90l126 -41 M89 46l59 19v23l110 36 40-13"
            stroke="#3774de"
            strokeWidth=".9"
          />
          <path
            d="M112 -23l35 -12 37 12 69 -22 M111 27l73 24 38-12 M69 -40l79 -26V-90l35 -11"
            stroke="url(#light-edge)"
            strokeWidth="1.2"
          />
          {[
            [147, -35],
            [184, 51],
            [295, -59],
            [148, 88],
            [148, -90],
            [260, 27],
          ].map(([x, y], i) => (
            <g key={i} transform={'translate(' + x + ' ' + y + ')'}>
              <circle r="9" fill="url(#aura)" />
              <circle r={i < 2 ? 2.2 : 1.45} fill="#9ceaff" />
            </g>
          ))}
        </g>
      </defs>
      <g mask="url(#fading)">
        <rect x="-440" y="-162" width="880" height="324" fill="url(#mesh)" />
        {hub && (
          <g opacity=".85">
            <use href="#trace" />
            <use href="#trace" transform="scale(-1 1)" />
          </g>
        )}
      </g>
      {hub && (
        <g transform="translate(0 -24)">
          <ellipse rx="260" ry="137" fill="url(#aura)" opacity=".8" />
          <g transform="translate(0 23) scale(1 .49)">
            <circle r="147" stroke="#3570e2" strokeWidth="1" opacity=".8" />
            <circle r="154" stroke="#448efa" strokeWidth="6" strokeDasharray="1 9" opacity=".62" />
            <circle
              r="134"
              stroke="url(#light-edge)"
              strokeWidth="2"
              strokeDasharray="22 64 90 34"
              opacity=".76"
            />
            <circle r="116" stroke="#488fff" strokeWidth="1.4" />
          </g>
          <ellipse rx="143" ry="66" cy="30" fill="url(#aura)" />
          <use href="#layer" transform="translate(0 23) scale(1.06 1)" />
          <use href="#plate" transform="translate(0 18)" fill="#2597ff" stroke="#50dbff" strokeWidth="3" />
          <use href="#layer" y="7" />
          <use
            href="#plate"
            transform="translate(0 1) scale(.96 .97)"
            fill="#26bfff"
            stroke="#90ecff"
            strokeWidth="2"
          />
          <use href="#layer" transform="translate(0 -11) scale(.96 .98)" />
          <use href="#plate" transform="translate(0 -11) scale(.88 .88)" stroke="#78bcff" strokeWidth="1" />
          <path d="M-71 -106H71V5L0 27 -71 5Z" fill="url(#beam)" />
          <ellipse cy="-20" rx="70" ry="44" fill="url(#aura)" />
          <g className="sigil" transform="translate(0 -29)">
            <path d="M-38 -22H-21L3 15 -5 27Z" fill="#76f4ff" />
            <path d="M-5 27 20 -22H38L8 27Z" fill="#e0faff" />
            <path d="M-11 -22H11L0 -2Z" fill="#8fbbff" />
          </g>
        </g>
      )}
    </svg>
  )
})
