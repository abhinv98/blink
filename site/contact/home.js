const $ = id => document.getElementById(id);
const form = $("note"), send = form.querySelector("button"), status = $("status");
send.disabled = false;
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (send.disabled) return;
  send.disabled = true;
  status.textContent = "Sending…";
  try {
    const result = await fetch("/api/contact", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    if (result.status === 429) {
      status.textContent = "Give it a minute and try again.";
      return;
    }
    if (!result.ok || !(await result.json()).saved) throw Error();
    form.reset();
    status.textContent = "Message received. Thank you!";
    react("mail");
  } catch {
    status.textContent = "I couldn’t save that. Check your details and try again.";
  } finally {
    send.disabled = false;
  }
});

const stage = $("top"), house = $("house"), canvas = $("actor"), c = canvas.getContext("2d");
const ink = "#0d2a1c", yellow = "#f6e016";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = v => Math.min(1, Math.max(0, v));
const smooth = v => clamp(v) ** 2 * (3 - 2 * clamp(v));
const mix = (a,b,t) => a + (b-a)*t;
const world = $("landscape"), g = world.getContext("2d");
const mobile = matchMedia("(max-width: 760px)");
const pi = Math.PI;
const pulse = u => Math.sin(pi * clamp(u));
const at = (t, from, to) => smooth((t-from)/(to-from));
const launch = 2.7, touchdown = 3.65, departure = 4.24;
let w, h, unit, ledge, perch, land, limit, seat, homeX, pixel, travel, arrival, steps;
let elapsed = 0, lastTime, lastPaint, lastWorld, frame, visible = false, paused = false;
let reaction = "", reacted = -10, audio, audible = false, lastNote = -1;
let gaze, atHome = false;
house.hidden = false;
function measure() {
  const rect = stage.getBoundingClientRect();
  const card = form.getBoundingClientRect();
  w = rect.width;
  h = rect.height - 12;
  pixel = Math.min(devicePixelRatio, 2);
  canvas.width = Math.ceil(w * pixel);
  canvas.height = Math.ceil(rect.height * pixel);
  world.width = canvas.width;
  world.height = 140 * pixel;
  unit = house.getBoundingClientRect().width / 500;
  homeX = parseFloat(getComputedStyle(house).left);
  seat = homeX + 236 * unit;
  ledge = card.top - rect.top;
  // Jump clear of the form fields, even with the keyboard open.
  perch = mobile.matches ? card.right - rect.left - 76*unit : card.left - rect.left + 91*unit;
  land = mobile.matches ? w-49*unit : card.left - rect.left - 48*unit;
  limit = homeX + 510*unit;
  travel = (limit + land - seat)/unit;
  steps = 2 * Math.round(travel/100);
  const nextArrival = departure + steps * .34;
  // Keep the current beat when rotating a phone or resizing a window.
  if (arrival && elapsed > departure) {
    const before = elapsed;
    elapsed = elapsed >= arrival ? nextArrival + elapsed - arrival
      : departure + (elapsed - departure)*(nextArrival - departure)/(arrival - departure);
    reacted += elapsed-before;
  }
  arrival = nextArrival;
  lastWorld = lastPaint = undefined;
  requestPaint();
}

function line(points, width = 4, color = ink) {
  c.beginPath();
  c.moveTo(points[0],points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i+1]);
  c.strokeStyle = color; c.lineWidth = width; c.stroke();
}
function pill(x,y,width,height,color) {
  c.beginPath(); c.roundRect(x,y,width,height,height/2); c.fillStyle = color; c.fill();
}
function text(value,x,y,size=18) {
  c.fillStyle = ink;
  c.font = "bold " + size + "px sans-serif";
  c.fillText(value,x,y);
}
function whistle(i) {
  if (!audible || lastNote === i) return;
  lastNote = i;
  const wave = audio.createOscillator(), gain = audio.createGain(), now = audio.currentTime;
  const hz = [784,988,1175,988,880,784,659,784][i%8];
  wave.frequency.setValueAtTime(hz*.93,now);
  wave.frequency.exponentialRampToValueAtTime(hz,now+.07);
  gain.gain.setValueAtTime(.001,now);
  gain.gain.exponentialRampToValueAtTime(.037,now+.045);
  gain.gain.exponentialRampToValueAtTime(.001,now+.26);
  wave.connect(gain).connect(audio.destination); wave.start();wave.stop(now+.28);
}
$("sound").onclick = () => {
  audio ||= new AudioContext();
  audio.resume();
  audible = !audible;
  $("sound").setAttribute("aria-pressed",audible);
  $("sound").textContent = audible ? "Sound on" : "Sound off";
  if (audible) whistle(0);
};

function react(what) {
  reaction = what;
  reacted = elapsed;
  if (what === "sky") {
    house.classList.toggle("night");
    lastWorld=undefined;
  }
  if (what === "light") house.classList.toggle("bright");
  const item = $(({leaf:"plant",music:"radio",coat:"coat",light:"lamp",sky:"window"})[what]);
  if (item && !reduced.matches && !paused) {
    item.animate({rotate:["0deg","-9deg","7deg","-3deg","0deg"]},550);
  }
  lastPaint = undefined;
  requestPaint();
}
house.onclick = e => react(e.target.closest("button")?.dataset.act || "knock");
stage.addEventListener("pointermove", e => {
  if (e.pointerType === "mouse") gaze = [e.clientX, e.clientY];
});
stage.addEventListener("pointerleave", () => { gaze = null; });

// The contour lines echo the layered island on Progress. Only the tread
// moves at full speed. All distances, including the baseline, are CSS pixels.
const contours = new Path2D("M0 0 C100 0 114 -41 197 -41 S310 0 400 0 S533 -22 583 -22 S653 0 720 0");
const leaves = new Path2D("M0 0 Q-1 -17 -14 -18 Q-15 -5 0 0 Q3 -26 18 -26 Q18 -7 0 0Z");
function ground(offset) {
  g.setTransform(pixel,0,0,pixel,0,128*pixel);
  g.clearRect(0,-128,w,140);
  g.lineJoin = g.lineCap = "round";
  g.strokeStyle = ink;
  g.save();
  g.beginPath(); g.rect(offset,-128,w-offset,128); g.clip();
  const scale = Math.min(unit,1);
  g.scale(scale,scale);
  const width = w/scale, distance = (offset-limit)/scale;
  // Anchor the final valley just beyond the rack. The rightmost sun
  // sits between the trees, independent of viewport width.
  const span=mobile.matches ? width : (w-limit)/scale;
  const start=mobile.matches ? width*.95+distance*.94 : width-span+distance*.28;
  const stretch=span/720;
  const night=house.classList.contains("night");
  // Fade out the last sliver of scenery as the room fills a phone.
  if (mobile.matches) g.globalAlpha=1-at(offset/limit,.68,.94);
  g.lineWidth = 2;
  for (let x=start;x>-span;x-=span) {
    g.save();
    g.translate(x,0);
    const sun=span*.35;
    if (x===start) {
      g.fillStyle=night ? ink : yellow;
      g.beginPath(); g.arc(sun,-29,30,0,2*pi); g.fill(); g.stroke();
      if (night) {
        g.fillStyle="#f7f7f7";
        g.beginPath(); g.arc(sun+11,-36,24,0,2*pi); g.fill();
      }
      g.beginPath();
      for (const [dx,dy] of [[55,-45],[77,-53]]) {
        g.moveTo(sun+dx-7,dy-3);
        g.quadraticCurveTo(sun+dx-1,dy-4,sun+dx,dy+2);
        g.quadraticCurveTo(sun+dx+1,dy-4,sun+dx+7,dy-3);
      }
      g.stroke();
    }
    g.scale(stretch,1);
    g.fillStyle = "#f7f7f7";
    for (let i=0;i<5;i++) {
      g.fill(contours); g.stroke(contours);
      g.translate(-4,6);
    }
    g.restore();
  }
  for (let x=width+distance*.66;x>-span;x-=span) {
    g.save(); g.translate(x-span*.31,0);
    for (const [dx,height,fill] of [[-21,55,"white"],[0,39,yellow]]) {
      g.fillStyle=fill;
      g.beginPath(); g.roundRect(dx-13,-height,26,height-8,13); g.fill(); g.stroke();
      g.beginPath(); g.moveTo(dx,0); g.lineTo(dx,-height*.61); g.lineTo(dx+5,-height*.61-5); g.stroke();
    }
    g.translate(-span*.15,0); g.fillStyle=ink; g.fill(leaves);
    g.translate(-span*.45,3); g.scale(.7,.7); g.fillStyle=yellow; g.fill(leaves); g.stroke(leaves);
    g.restore();
  }
  g.restore();
  g.fillStyle=ink; g.fillRect(0,-1.5,w,4);
  g.lineWidth=2;
  for (let x=offset%32-32;x<w+7;x+=32) {
    g.beginPath(); g.moveTo(x,2); g.lineTo(x-6,9); g.stroke();
  }
}

function cup(x,y,sip,t) {
  c.save(); c.translate(x,y);
  c.rotate(sip*.54);
  c.strokeStyle=ink; c.lineWidth=2.6;
  c.beginPath(); c.arc(10,-1,5,0,pi*2); c.stroke();
  c.beginPath(); c.roundRect(-10,-7,20,15,[2,2,7,7]); c.fillStyle="white"; c.fill(); c.stroke();
  line([-8,-3,8,-3],2,yellow);
  c.restore();
  c.save(); c.translate(x,y);
  for (const side of [-1,1]) {
    const v=(t*.77+side*.25+1)%1;
    c.globalAlpha=(1-sip)*(1-v)*.68;
    const dx=side*4;
    c.beginPath(); c.moveTo(dx,-11);
    c.bezierCurveTo(dx+5,-15,dx-7,-18,dx+3*Math.sin(t*5),-21-12*v);
    c.strokeStyle=ink; c.lineWidth=1.6; c.stroke();
  }
  c.restore();
}

// A pair of Blink marks. The bottom lid and three lashes become the logo
// as each eye shuts. Clip the moving pupils to the open almond.
function eye(side, open, dx, dy) {
  c.save(); c.translate(side*14,0);
  c.beginPath(); c.moveTo(-10,-1); c.quadraticCurveTo(0,6+6*open,10,-1);
  c.quadraticCurveTo(0,6-22*open,-10,-1);
  c.fillStyle=yellow; c.fill(); c.strokeStyle=yellow; c.lineWidth=1.6; c.stroke();
  if (open>.12) {
    c.save(); c.clip();
    c.translate(dx,dy-1);
    pill(-5,-5,10,10,ink); pill(.4,-3.5,2.7,2.7,yellow);
    c.restore();
  }
  if (open<.45) {
    for (const x of [-6,0,6]) line([x,2,x*1.28,2+4*(1-open)],2.1,yellow);
  }
  c.restore();
}

// Solve a hinged limb from its two ends. Hands stay on the ledge while
// the shoulders rise, and knees fold when the soles meet the ground.
function limb(x,y,tx,ty,length,side,weight) {
  const dx=tx-x, dy=ty-y, d=Math.hypot(dx,dy)||.01;
  const bend=side*Math.sqrt(Math.max(0,length**2-d*d/4))/d;
  line([x,y,(x+tx)/2-dy*bend,(y+ty)/2+dx*bend,tx,ty],weight);
}

// Alternate the swing foot. Its partner stays planted in moving world
// coordinates, including the shorter first and last steps.
function foot(side, distance) {
  const stride=travel/steps;
  const s=distance/stride;
  const i=2*Math.floor((s+(side===1?1.5:.5))/2)+(side===1?0:1);
  if (i>steps) return [distance-travel+side*10,0];
  const start=Math.max(0,i-.5), end=Math.min(steps,i+.5);
  const u=clamp((s-start)/(end-start));
  const from=i<2 ? side*10 : -(i-1)*stride;
  const to=i>=steps-1 ? -travel+side*10 : -(i+1)*stride;
  const lift=pulse(u);
  return [distance+mix(from,to,smooth(u)),lift];
}

function person(t, x, y, rise, air, distance, walk, inside) {
  const home=t-arrival, sit=at(home,.06,.71);
  const age=paused || reduced.matches ? .55 : elapsed-reacted, act=age<2.2 ? reaction : "";
  const response=at(age,0,.2)-at(age,1.6,2.2);
  const dance=act==="music" ? response*Math.sin(age*14) : 0;
  const wave=["knock","mail","coat"].includes(act) ? response*sit : 0;
  const startled=act==="knock" ? pulse(age/.48) : 0;
  const beat=pi*distance*steps/travel;
  const bend=18*pulse((t-1.36)/.69)+17*pulse((t-2.29)/.41)
    +19*pulse((t-touchdown)/.36)-4*pulse((t-touchdown-.36)/.21);
  const pickup=at(home,1.3,2.02), reach=at(home,.78,1.3)-pickup;
  const glance=act==="sky"||act==="light" ? response : 0;
  const automaticSip=pulse((Math.max(0,home-2.4)%5.7)/2.15)**1.5;
  const sip=act==="tea" ? mix(automaticSip,1,response*pickup)
    : automaticSip*(1-wave)*(1-glance);
  const hip=-45+sit*6+bend+walk*(4*Math.sin(beat)**2-1.5)+air*5;
  const shoulder=hip-32+sit*1.3*Math.sin(t*2.4)+bend*.61+reach*10-6*Math.abs(dance)-6*startled;
  const lean=-6*walk+sit*5+dance*6-bend*.43-33*reach-5*sip-6*pulse((t-.54)/.95);
  const head=shoulder-15;
  const grip=1-at(t,1.6,1.96);
  const cupX=mix(163-inside,lean-37+12*sip,pickup);
  const cupY=mix(-51,shoulder+18-17*sip,pickup);

  for (const side of [1,-1]) {
    const [step,lift]=foot(side,distance);
    const hook=side===-1 ? pulse((t-1.09)/.61) : pulse((t-1.44)/.56);
    const toe=mix(step+side*air*16+side*hook*10,-34+side*8,sit);
    const sole=-4-16*lift-air*(side===1?32:14)-hook*(side===1?19:32);
    // Both shins drop vertically from the chaise when seated.
    const knee=Math.sqrt(Math.max(0,26**2-((sole-hip)**2+toe**2)/4));
    const angle=Math.atan2(toe,sole-hip);
    const facing=mix(side, -1, Math.max(walk,air));
    const spread=.4+.6*Math.max(walk,air,at(bend,0,13));
    const kx=mix(toe/2+facing*Math.cos(angle)*knee*spread,toe+4,sit);
    const ky=mix((hip+sole)/2-facing*Math.sin(angle)*knee,hip,sit);
    if (walk>0) line([0,hip,kx,ky,toe,sole],8,"#fff");
    line([0,hip,kx,ky,toe,sole],5);
    c.save(); c.translate(toe,sole); c.rotate(-lift*.64+side*air*.61);
    pill(-11,-4,16,8,ink); line([-8,.6,-3,.6],2,yellow); c.restore();
  }
  if (walk>0) line([0,hip,lean,shoulder-5],9,"#fff");
  line([0,hip,lean,shoulder-5],6);

  for (const side of [-1,1]) {
    const swing=side*Math.sin(beat)*walk;
    let handX=lean+side*(14*(1-walk)+20*air)+swing*29;
    let handY=shoulder+32-13*Math.abs(swing)-air*32;
    handX=mix(handX,side*24,grip);
    handY=mix(handY,-rise,grip);
    if (side===-1) {
      const hold=at(home,.73,1.3);
      handX=mix(handX,cupX+12,hold);
      handY=mix(handY,cupY+5*sip,hold);
    } else {
      handX=mix(handX,22,sit);
      handY=mix(handY,-44,sit);
      handX=mix(handX,48+7*Math.sin(age*17),wave);
      handY=mix(handY,shoulder-20,wave);
    }
    const fold=side===1 ? -1+2*wave : 1-2*Math.max(sit,walk);
    limb(lean,shoulder,handX,handY,19,fold,4.5);
    pill(handX-4.5,handY-4.5,9,9,ink);
  }

  c.save();
  // A little yellow neckerchief trails the movement and settles at rest.
  c.translate(lean,shoulder+2);
  const breeze=Math.max(walk,air);
  const tail=16+breeze*30, flutter=3*Math.sin(11*t)*breeze;
  const fall=19-breeze*23+flutter;
  c.beginPath(); c.moveTo(1,0);
  c.bezierCurveTo(14,-3,tail-12,fall-6,tail,fall-6);
  c.lineTo(tail-3,fall); c.lineTo(tail+1,fall+5);
  c.bezierCurveTo(tail-10,fall+7,12,7,1,6);
  c.closePath(); c.fillStyle=yellow; c.fill(); c.lineWidth=2; c.strokeStyle=ink; c.stroke();
  pill(-11,-2,22,9,ink); pill(-9,0,18,5,yellow);
  c.restore();
  c.save();
  c.translate(lean,head);
  c.rotate(glance*.32-.14*sip+dance*.16-.14*air-.16*reach+.075*Math.cos(beat)*walk-.19*pulse((t-.55)/.81));
  c.scale(1+bend*.005,1-bend*.006);
  if (inside>305 && inside<493 && walk>0) pill(-34,-18,68,36,"#fff");
  pill(-32,-16,64,32,ink);
  const look=gaze && sit===1 && !reduced.matches && !paused;
  const dx=look ? 3*Math.tanh((gaze[0]-x)/145) : 1.8*Math.sin(5*t)*grip-2*walk;
  const dy=look ? 2*Math.tanh((gaze[1]+window.scrollY-y-head*unit)/135) : 1.4*pulse((t-1.97)/.56);
  const blink=Math.max(pulse((t%3.68-.85)/.23),pulse((t-touchdown)/.22),at(sip,.62,.86));
  for (const side of [-1,1]) {
    const wink=side===1 && act==="leaf" ? response : 0;
    eye(side,1-Math.max(blink,wink),mix(dx,3,wave),dy-2*glance);
  }
  c.restore();
  if (pickup>0) cup(cupX,cupY,sip,t);
  if ((walk>.1 && inside>393) || act==="music") {
    const clock=act==="music" ? age : t-departure;
    whistle(Math.floor(clock*3));
    for (let i=0;i<2;i++) {
      const u=(clock*1.45+i*.5)%1;
      c.globalAlpha=pulse(u);
      text(i?"♫":"♪",-44-u*32,head-4-30*u,20);
    }
    c.globalAlpha=1;
  } else if (act) {
    c.globalAlpha=response;
    text(({mail:"✉",tea:"♥",knock:"!",light:"!",sky:house.classList.contains("night")?"☾":"☀",leaf:"♥",coat:"?"})[act],-42,head-21,22);
    c.globalAlpha=1;
  }
}

function draw(t) {
  const progress=clamp((t-departure)/(arrival-departure));
  const ramp=.12;
  const p=(progress<ramp ? progress**2/(2*ramp) : progress>1-ramp ?
    1-ramp-(1-progress)**2/(2*ramp) : progress-ramp/2)/(1-ramp);
  const offset=limit*p;
  const walk=at(progress,0,ramp)*at(1-progress,0,ramp);
  if (lastWorld!==offset) {
    ground(offset);
    house.style.transform="translateX("+(offset-limit)+"px)";
    house.inert = p<1;
    house.classList.toggle("in-transit",p<1);
    lastWorld=offset;
  }
  c.setTransform(pixel,0,0,pixel,0,0);
  if (lastPaint!==undefined && t>arrival+1 && atHome) {
    c.clearRect(homeX,h-250*unit,500*unit,250*unit+12);
  } else {
    c.clearRect(0,0,w,h+12);
  }
  atHome=t>arrival+1;
  c.lineCap=c.lineJoin="round";
  const a=clamp((t-launch)/(touchdown-launch));
  const air=4*a*(1-a);
  const rise=117-48*at(t,.06,.59)+7*at(t,.81,1.06)-76*at(t,1.06,1.7);
  const x=mix(perch,land,a)+(seat-land)*p-(mobile.matches ? -8 : 81)*unit*air;
  const y=mix(ledge+unit*rise,h,a*a)-air*unit*61;
  const inside=(x-homeX+limit-offset)/unit;
  const open=at(451-inside,0,66)-at(319-inside,0,68);
  const knock=reaction==="knock" && !paused && !reduced.matches ? pulse((elapsed-reacted)/1.25) : 0;
  $("door").style.transform="scaleX("+(1-.91*open-.61*knock)+")";
  $("coat").style.transform="rotate("+(Math.sin(t*17)*6*pulse((496-inside)/111))+"deg)";

  if (offset>0) {
    c.save(); c.translate(homeX+offset-limit,h); c.scale(unit,unit);
    if (t<=arrival+1.3) cup(163,-51,0,t);
    for (let i=0;i<3;i++) {
      const v=(t*.46+i/3)%1;
      c.globalAlpha=.43*pulse(v);
      c.lineWidth=2; c.strokeStyle=ink;
      const lift=23*v;
      c.beginPath(); c.roundRect(88-29*v+6*Math.sin(v*6),-211-lift,10+v*16,4+v*4,5); c.stroke();
    }
    c.restore();
  }
  if (t>=launch) {
    c.save(); c.translate(x,h-1); c.scale(unit,unit);
    c.globalAlpha=.17*a;
    c.fillStyle=ink; c.beginPath(); c.ellipse(0,0,12+17*a+5*walk,3,0,0,2*pi); c.fill();
    c.restore();
  }
  c.save();
  if (t<launch) {
    c.beginPath(); c.rect(0,0,w,ledge+1); c.clip();
  }
  c.translate(x,y); c.scale(unit,unit);
  if (air>0) {
    c.translate(0,-52);
    c.rotate(mobile.matches ? .2*air : -2*pi*at(a,.065,.87));
    c.scale(1+.08*air,1-.2*air);
    c.translate(0,52);
  }
  person(t,x,y,rise,air,travel*p,walk,inside);
  c.restore();
  if (t<1.73) {
    for (const side of [-1,1]) {
      const lift=at(t,side<0?0:.1,side<0?.16:.27)*(1-at(t,1.47,1.73));
      pill(perch+(side*24-5)*unit,ledge-4*unit*lift,10*unit,9*unit*lift,ink);
    }
  }
  if (t>=touchdown && t<touchdown+.5) {
    const v=(t-touchdown)/.5;
    c.save(); c.translate(land,h); c.scale(unit,unit); c.globalAlpha=1-v;
    for (const side of [-1,1]) for (let i=0;i<4;i++) {
      const dx=side*(14+Math.sqrt(v)*(26+i*12)), dy=-5-(16+i%3*13)*pulse(v);
      const r=(1-v)*(4+i%3);
      pill(dx-r,dy-r,2*r,2*r,i%2?ink:yellow);
    }
    c.restore();
  }
}

function requestPaint() {
  if (visible && !document.hidden && !frame) frame=requestAnimationFrame(paint);
}
function paint(ms) {
  frame=undefined;
  if (!visible || document.hidden) return;
  if (!paused && !reduced.matches && lastTime!==undefined) elapsed+=(ms-lastTime)/1000;
  lastTime=ms;
  if (!paused && !reduced.matches) requestPaint();
  const time=reduced.matches ? arrival+2.1 : elapsed;
  if (lastPaint!==undefined && time>arrival+3 && ms-lastPaint<33) return;
  draw(time);
  lastPaint=ms;
}
function resumeVisible() {
  lastTime=undefined;
  requestPaint();
}
function pause(value) {
  paused=value;
  $("pause").textContent=paused?"Resume":"Pause";
  resumeVisible();
}
$("pause").onclick=()=>pause(!paused);
$("replay").onclick=()=>{
  elapsed=0; reaction=""; lastNote=-1;
  house.classList.remove("night","bright");
  pause(false);
  window.scrollTo({top:Math.max(0,h+12-innerHeight),behavior:"instant"});
};
reduced.addEventListener("change",()=>{
  reaction="";
  lastPaint=undefined;
  pause(false);
});
document.addEventListener("visibilitychange",resumeVisible);
new IntersectionObserver(([entry])=>{
  visible=entry.isIntersecting;
  resumeVisible();
}).observe(stage);
const observer=new ResizeObserver(measure);
observer.observe(stage);
observer.observe(form);
measure();
