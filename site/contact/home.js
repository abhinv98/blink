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
let lastPaint = 0;
let w, h, unit, ledge, perch, land, limit, seat, homeX, pixel, start, frame;
let reaction = "", reacted = -10, audio, audible = false, lastNote = -1;
house.hidden = false;
function measure() {
  w = stage.clientWidth;
  h = stage.clientHeight;
  pixel = Math.min(devicePixelRatio, 2);
  canvas.width = w * pixel;
  canvas.height = h * pixel;
  unit = house.offsetWidth / 500;
  homeX = house.offsetLeft;
  seat = homeX + 236 * unit;
  perch = form.offsetLeft + form.offsetWidth * .26;
  ledge = form.offsetTop;
  land = w <= 760 ? .83 * w : form.offsetLeft - unit * 18;
  limit = homeX + house.offsetWidth + 12;
}
new ResizeObserver(measure).observe(stage);
measure();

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
  reacted = performance.now()/1000;
  if (what === "sky") house.classList.toggle("night");
  if (what === "light") house.classList.toggle("bright");
  const item = $(({leaf:"plant",music:"radio",coat:"coat",light:"lamp",sky:"window"})[what]);
  if (item && !reduced.matches) {
    item.style.transformBox = "fill-box";
    item.style.transformOrigin = what === "light" ? "top" : "bottom";
    item.animate({ transform:["rotate(0)","rotate(-9deg)","rotate(7deg)","rotate(-3deg)","rotate(0)"] },550);
  }
}
house.onclick = e => react(e.target.closest("button")?.dataset.act || "knock");

// Body coordinates are in the same units as the illustrated room.
function person(t, now, phase, walk, jump, sit) {
  const climbing = t < 2.15, jumping = t >= 2.65 && t < 3.52;
  const age = now - reacted, active = age < 2;
  const act = active ? reaction : "";
  const wave = ["coat","knock","mail"].includes(act);
  const sway = Math.sin(phase), bob = Math.abs(sway)*4*walk;
  const dance = act === "music" ? Math.sin(age*14) : 0;
  const bend = 18*Math.sin(Math.PI*clamp((t-2.24)/.41)) + 19*Math.sin(Math.PI*clamp((t-3.52)/.35));
  const hip = -44 + sit*9 + bend - bob;
  const shoulder = hip-32 + bend*.43 - Math.abs(dance)*5;
  const lean = -5*walk + sit*6 + dance*7;
  const sip = sit * (act === "tea" ? smooth(age*4)*smooth((2-age)*3) : smooth((Math.sin((t-9)*1.75)+.1)*1.6));
  const headY = shoulder-15 - (act === "knock" ? 5 : 0);
  const waving = wave && sit;
  // Knees and elbows bend between their anchored ends.
  for (const side of [-1,1]) {
    const step = side*sway, lift = Math.max(0,side*Math.cos(phase));
    const footX = mix(step*21*walk + side*10 + side*jump*13, -26 + side*8, sit);
    const footY = -3 - lift*12*walk - jump*(side===1?22:12);
    line([0,hip, mix(footX*.46-4-bend*.5-jump*14,footX-4,sit),mix((hip+footY)*.5,hip,sit),footX,footY],5);
    line([footX-8,footY,footX+2,footY],6);
  }
  line([0,hip,lean,shoulder-7],6);
  const cupX = lean - 33 + 11*sip, cupY = shoulder + 14 - 18*sip;
  for (const side of [-1,1]) {
    const stride = -side*sway*walk;
    let handX = lean+side*15+stride*20+side*jump*19;
    let handY = shoulder+28-12*Math.abs(stride)-jump*46;
    if (climbing) {
      const reach = 1-smooth((t-1.66)/.49);
      handX = mix(handX,side*23,reach);
      handY = mix(handY,-94*(1-smooth((t-.35)/1.62)),reach);
    }
    if (side===-1) {
      handX = mix(handX,cupX+6,sit); handY = mix(handY,cupY,sit);
    } else if (waving) {
      handX = 38+9*Math.sin(age*18); handY = shoulder-26;
    }
    line([lean,shoulder,lean+side*15+stride*12,shoulder+(waving&&side===1?-2:16)-jump*12,handX,handY],4.6);
    pill(handX-4,handY-4,8,8,ink);
  }
  c.save();
  c.translate(lean,headY);
  c.rotate((act==="sky"||act==="light" ? .28 : act==="leaf" ? -.25 : -.1*sip) + dance*.14);
  pill(-31,-16,62,32,ink);
  const shut = t%3.4<.15 || sip>.92 || act==="leaf";
  for (const side of [-1,1]) {
    c.save();c.translate(side*13,0);
    c.beginPath(); c.moveTo(-9,-2); c.quadraticCurveTo(0,6,9,-2);
    if (shut) {
      c.strokeStyle=yellow;c.lineWidth=2.4;c.stroke();
      for(const dx of [-5,0,5]) line([dx,1,dx*1.26,4],2,yellow);
    } else {
      c.quadraticCurveTo(0,-12,-9,-2); c.fillStyle=yellow;c.fill();
      pill((waving?2:-2)-3,-5,6,6,ink);
    }
    c.restore();
  }
  c.restore();
  if (sit>.95) {
    c.save();c.translate(cupX,cupY); c.rotate(sip*.48);
    c.beginPath();c.arc(10,0,5,0,Math.PI*2);c.lineWidth=3;c.strokeStyle=ink;c.stroke();
    c.beginPath();c.roundRect(-10,-7,20,15,[1,1,6,6]);c.fillStyle="white";c.fill();c.stroke();
    for(const dx of [-4,3]) line([dx,-12,dx+2*Math.sin(t*6),-17,dx,-21],1.6,ink);
    c.restore();
  }
  if (walk || act==="music") {
    const clock = walk ? t-4 : age;
    whistle(Math.max(0,Math.floor(clock*3.5)));
    for(let i=0;i<2;i++) {
      const u=(clock*1.4+i*.5)%1;
      c.globalAlpha=1-u;text(i?"♫":"♪",-45-u*28,headY-5-24*u,19); c.globalAlpha=1;
    }
  } else if (active) {
    text(({mail:"✉",tea:"♥",knock:"!",light:"!",sky:"☾",leaf:"♥",coat:"?"})[act]||"Hi!",-45,headY-22,21);
  }
}

function paint(ms) {
  const now=ms/1000, t = reduced.matches ? 11 : (ms-start)/1000;
  if (t>10 && ms-lastPaint < (reduced.matches ? 200 : 40)) { frame=requestAnimationFrame(paint); return; }
  lastPaint=ms;
  const progress=clamp((t-4)/4.65), p=smooth(progress);
  const travel=limit+land-seat;
  const offset=limit*p;
  const sit=smooth((t-8.65)/.6);
  house.style.transform='translateX('+(offset-limit)+'px)';
  house.inert = t<8.65;
  house.classList.toggle("in-transit", t<8.65);
  c.setTransform(pixel,0,0,pixel,0,0);c.clearRect(0,0,w,h);
  c.lineCap=c.lineJoin="round";
  // The floor moves right by exactly the distance travelled by the house.
  for(let i=offset%32-32;i<w;i+=32) line([i,h-2,i+5,h-7],2.5);
  const a=clamp((t-2.65)/.87), arc=4*a*(1-a);
  const climb=smooth((t-.35)/1.62);
  const x=mix(perch,land,a)+(seat-land)*p;
  const y=mix(ledge+unit*94*(1-climb),h,a*a)-arc*unit*37;
  c.save();
  if (t<2.1) {
    c.beginPath();c.rect(0,0,w,ledge+1);c.clip();
  }
  c.translate(x,y);c.scale(unit,unit);
  const walk = smooth(progress*7)*smooth((1-progress)*7);
  person(t,now,travel*p/unit/21,walk,arc,sit);
  c.restore();
  if (t<1.7) for(const side of [-1,1])pill(perch+side*23*unit-5*unit,ledge-3*unit,10*unit,8*unit,ink);
  if (t>=3.52&&t<3.88) {
    const v=(t-3.52)/.36;
    c.globalAlpha=1-v;
    for(const side of [-1,1])line([land+side*(16+v*18),h-4,land+side*(25+v*22),h-12],3);
    c.globalAlpha=1;
  }
  frame=requestAnimationFrame(paint);
}
function replay() { start=performance.now();reaction="";lastNote=-1; }
$("replay").onclick=()=>{replay();stage.scrollIntoView({block:"start",behavior:"instant"});};
replay();
new IntersectionObserver(([entry])=>{
  cancelAnimationFrame(frame);
  if(entry.isIntersecting)frame=requestAnimationFrame(paint);
}).observe(stage);
