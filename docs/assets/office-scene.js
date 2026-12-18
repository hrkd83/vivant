// One self-contained cutaway per department. Coordinates also locate the HTML seat controls.
function officeScene(id, seat) {
  const pr = id === 'pr';
  const prefix = pr ? 'atelier' : 'observatory';
  const accent = pr ? '#67f6d2' : '#c099ff';
  const light = pr ? '#a3fcff' : '#afbfff';
  const reflected = pr ? '#257b8c' : '#535096';
  const ink = '#10213a';
  const url = key => 'url(#' + prefix + key + ')';
  const gradient = (key,a,b,x=0) => '<linearGradient id="'+prefix+key+'" x2="'+x+'" y2="1"><stop stop-color="'+a+'"/><stop offset="1" stop-color="'+b+'"/></linearGradient>';
  const repeat = (n,draw) => Array.from({length:n},(_,i)=>draw(i)).join('');
  const slab = 'M9 110 110 65H310L411 110V151L321 187H99L9 151Z';

  function plant(x,y,s) {
    return `<g transform="translate(${x} ${y}) scale(${s})">
      <ellipse rx="15" ry="5" cy="1" fill="#061629" opacity=".5"/>
      <path d="M-9-15H9L7 0Q0 5-7 0Z" fill="${url('pot')}"/>
      <ellipse rx="9" ry="3.4" cy="-15" fill="#1d3547" stroke="#6c9eb9"/>
      ${[-58,-24,31,62,10].map((angle,i)=>`<path transform="translate(0 -15) rotate(${angle}) scale(${.74+i%3*.14})" d="M0 1Q-10-14 0-25Q8-13 0 1" fill="${['#29a993','#42dbb3','#207f84','#61dbb2','#9ef0ba'][i]}"/>`).join('')}
    </g>`;
  }

  function windowBay(mirror) {
    return `<g transform="${mirror?'translate(420 0) scale(-1 1)':''}">
      <path fill="${url('wall')}" d="M9 109V50L110 5V65Z"/>
      <path fill="#6a8eb2" d="M9 50 110 5V8L9 53Z"/>
      <g transform="matrix(1 -.445 0 1 20 54)">
        <rect width="80" height="44" rx="1.5" fill="${url('sky')}"/>
        ${repeat(10,i=>{
          const h = 7+(i*11+(mirror?8:4))%20;
          return `<rect x="${i*8}" y="${44-h}" width="8" height="${h}" fill="${i%2?'#427fac':'#316297'}" opacity=".7"/>
          ${repeat(Math.floor(h/5),j=>`<path d="M${i*8+2} ${47-h+j*5}h4" stroke="${light}" stroke-width="1.5" opacity=".73"/>`)}`;
        })}
        <path d="M3 0H20L43 44H25ZM55 0H61L80 38V44H76Z" fill="white" opacity=".11"/>
        <path d="M20 0V44M40 0V44M60 0V44M0 15H80" stroke="#243d5f" stroke-width="2"/>
        <path d="M-3 44H83V47H-3Z" fill="#779fc6"/>
      </g>
      <path d="M19 102 99 66 189 102 109 138Z" fill="${url('beam')}" opacity=".28"/>
      ${repeat(3,i=>`<path d="M${39+i*20} ${93-i*9}l90 37" stroke="#b4ecff" stroke-width="2" opacity=".11"/>`)}
    </g>`;
  }

  function wallPanel() {
    const diagram = pr ? `
      <rect x="5" y="6" width="25" height="20" rx="2" fill="#2e6b8c"/>
      <circle cx="23" cy="11" r="2.6" fill="#ffe193"/>
      <path d="m5 23 9-10 7 7 4-4 5 6v4H5Z" fill="${accent}"/>
      <path d="M35 9H59M35 14H53M35 19H61M35 24H49" stroke="#bbdef5" stroke-width="2"/>
      ` : `<circle cx="33" cy="16" r="13" fill="#302d5d" stroke="#a092fb"/>
      <path d="m33 7 8 3v6q0 5-8 10-8-5-8-10v-6z" fill="${accent}"/>
      <path d="m29 16 3 3 5-6" stroke="#283d6e" stroke-width="2" fill="none"/>
      <path d="M3 19H9L12 9 15 23 18 16H22M45 16H50L53 10 56 22 59 16H63" fill="none" stroke="#73cfff" stroke-width="1.5"/>`;
    return `<g transform="translate(121 19)">
      <rect width="66" height="32" rx="3" fill="#11233d" stroke="#5d85af" stroke-width="2"/>
      ${diagram}
      <g transform="translate(110)">
        <rect width="66" height="32" rx="3" fill="#11233d" stroke="#5d85af" stroke-width="2"/>
        ${repeat(9,i=>`<path d="M${7+i*6.4} 27v-${4+(i*5)%13+i*.63}" stroke="${i%3?reflected:accent}" stroke-width="4"/>`)}
        <path d="m6 18 10-5 7 2 12-8 8 4 14-7" fill="none" stroke="${light}" stroke-width="1.7"/>
      </g>
      <circle cx="89" cy="10" r="8.4" fill="#e3f0ff" stroke="#1b2b43" stroke-width="2"/>
      <path d="M89 4V10H84" stroke="#334471" fill="none" stroke-width="1.6" stroke-linecap="round"/>
    </g>`;
  }

  function station(x,y,i) {
    const skin = ['#edaf89','#ffca9e','#da9675'][i];
    const shirt = (pr?['#78c5e6','#416da7','#30c5b2']:['#628de7','#9271e3','#abbbf3'])[i];
    const hair = (pr?['#4a2b2c','#192435','#38263b']:['#322234','#253042','#603d3b'])[i];
    const style = (i+(pr?0:1))%3;
    return `<g transform="translate(${x} ${y}) scale(${i===2?-1:1} 1)">
      <ellipse cx="5" cy="37" rx="53" ry="13" fill="#081326" opacity=".49"/>
      <path d="M-12 11V35m-13 3 13-3 14 3" fill="none" stroke="#15253a" stroke-width="5" stroke-linecap="round"/>
      <rect x="-23" y="-13" width="28" height="36" rx="9" fill="#152740" stroke="#537395" stroke-width="2"/>
      <path d="M-19-8H0V12H-19Z" fill="#273d5a"/>
      <path d="M-6 11Q4 8 14 18L16 32H9L4 23-6 22Z" fill="#192c49"/>
      ${style===0?`<path d="M-11-19Q-18 4-6 6H9V-18Z" fill="${hair}"/>`:''}
      <path d="M-14 14V1Q-14-8-4-9H4Q13-7 13 3L16 14Z" fill="${shirt}"/>
      <path d="M-4-11H5L4-6 1-3-4-6Z" fill="${skin}"/>
      <path d="M-5-8 1-4 5-8 6-5 2 0-2-3Z" fill="#eaf7fb"/>
      <path d="M-1-7C-17-9-17-31-2-32Q12-32 12-20V-16Q12-7-1-7" fill="${skin}"/>
      <path d="${[
       'M-10-10Q-17-17-12-27Q-6-36 6-31Q12-29 13-18Q5-20 1-25Q-1-20-7-18L-7-10Z',
       'M-9-12Q-14-15-12-24L-16-25L-9-29Q-3-34 6-31L14-33L12-28L15-27L11-21Q3-20 0-23L-6-16Z',
       'M-9-10Q-17-21-11-28L-9-30Q2-36 9-29L14-21Q8-23 4-26Q2-19-7-17Z'
      ][style]}" fill="${hair}"/>
      ${style===2?`<circle cx="-9" cy="-29" r="6" fill="${hair}"/>`:''}
      <circle cx="-6.5" cy="-16" r="2.5" fill="${skin}"/>
      <path d="M1-17v1m7-1v1" stroke="#262131" stroke-width="1.9" stroke-linecap="round"/>
      <path d="M3-12q2 1.5 4 0" stroke="#a36158" stroke-width="1.1" fill="none"/>
      ${i===1?'<g fill="none" stroke="#263455" stroke-width="1.2"><rect x="-2" y="-19" width="6.5" height="5.5" rx="1.8"/><rect x="5.6" y="-19" width="6.5" height="5.5" rx="1.8"/><path d="M-7-18H-2M4-17H6"/></g>':''}
      <path d="M-34 10V33L-10 44V20M42 12V34L18 43V19" fill="#283c58" stroke="#132640" stroke-width="1.5"/>
      <path d="M-37 10 16 4 49 15 0 26-37 14Z" fill="#486782"/>
      <path d="M-37 9-11 4 48 10 49 15 0 23-37 13Z" fill="${url('desk')}"/>
      <path d="M-37 13 0 23 49 15" fill="none" stroke="#c7ecff" opacity=".8"/>
      <path d="M-13 12 9 10 17 14-5 17Z" fill="#284261"/>
      <path d="M-8 13 9 11.5M-5 15 12 13" stroke="#94c1d7" stroke-width="1"/>
      <path d="M-10 0-12 7-4 11M10 0 13 6 10 9" stroke="${shirt}" fill="none" stroke-width="6" stroke-linejoin="round"/>
      <path d="M-5 10-2 11M11 8 8 9" stroke="${skin}" stroke-width="5" stroke-linecap="round"/>
      <g transform="translate(16 -9) skewY(8)">
        <path d="M14 13V19M8 20H21" stroke="#253752" stroke-width="3" stroke-linecap="round"/>
        <rect width="29" height="17" rx="1.8" fill="#172338" stroke="#395173" stroke-width="2"/>
        <path d="M2 3H26" stroke="${accent}" stroke-width="1.3"/>
        <path d="M4 8H14M4 11H11M4 14H16" stroke="#6593c0" stroke-width="1.4"/>
        <path d="M19 14V9M22 14V11M25 14V6" stroke="${accent}" stroke-width="1.8"/>
      </g>
      <path d="M-27 4V11Q-24 14-20 11V4" fill="#e6f6ff"/>
      <ellipse cx="-23.5" cy="4" rx="3.5" ry="1.4" fill="#785044" stroke="white" stroke-width=".9"/>
    </g>`;
  }
  if (Number.isInteger(seat)) {
    return '<svg class="portrait" aria-hidden="true" viewBox="-22 -40 44 44">'+station(0,0,seat)+'</svg>';
  }
  const route='M103 162Q140 158 169 135L200 119Q210 114 222 120L255 137Q281 158 319 162';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 200" aria-hidden="true" style="display:block;width:100%;height:auto">
    <defs>
      ${gradient('wall',reflected,'#243858')}${gradient('floor','#203454','#425978')}
      ${gradient('pot','#a8d0e7','#4a6e95',1)}${gradient('desk','#d1edff','#7092b2',.5)}
      ${gradient('sky',pr?'#478fc0':'#6956aa',pr?'#d4f9ee':'#fabfa6')}
      ${gradient('beam',light,'#283d59',.7)}
      <pattern id="${prefix}tile" width="64" height="30" patternUnits="userSpaceOnUse">
        <path d="M0 0 64 30M0 30 64 0" stroke="#a4d2fd" opacity=".16" fill="none"/>
      </pattern>
    </defs>
    <style>
      @keyframes vivant-transfer{to{stroke-dashoffset:-240}}
      .dispatch-dot{animation:vivant-transfer 5s linear infinite}
      .paused .dispatch-dot{animation-play-state:paused}
      @media(prefers-reduced-motion:reduce){.dispatch-dot{animation:none}}
    </style>
    <path d="${slab}" transform="translate(0 6)" fill="#1f3253" stroke="#426486" stroke-width="1.5"/>
    <path d="${slab}" fill="${url('floor')}"/><path d="${slab}" fill="${url('tile')}"/>
    <path d="M110 5H310V65H110Z" fill="${url('wall')}"/>
    <path d="M110 6H310M110 64H310" stroke="#7e9bbd" stroke-width="2"/>
    ${windowBay(false)}${windowBay(true)}${wallPanel()}
    ${plant(126,87,.82)}${plant(294,87,.82)}
    ${station(210,77,1)}${station(79,120,0)}${station(341,120,2)}
    ${plant(23,143,.96)}${plant(397,143,.96)}
    <g fill="none" stroke-linecap="round">
      <path d="${route}" stroke="#102639" stroke-width="5" opacity=".7"/>
      <path d="${route}" stroke="${accent}" stroke-width="2" stroke-dasharray="2 5"/>
      <path d="${route}" class="dispatch-dot" stroke="white" stroke-width="4" stroke-dasharray="6 114"/>
      <path d="M9 152 99 188H321L411 152" stroke="${accent}" opacity=".68" stroke-width="1.4"/>
    </g>
    ${[[103,162],[210,117],[319,162]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="4" fill="${accent}" stroke="#122842" stroke-width="1.7"/>`).join('')}
  </svg>`;
}

// The React cockpit shares this asset with the original stand-alone preview.
if (typeof window !== 'undefined') window.officeScene = officeScene;
