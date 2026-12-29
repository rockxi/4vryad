import type { Skin } from './skins.ts'

// Per-surface effects use object coordinates. The patterns stay fixed on the
// physical board while reflections move with the camera.
const wood = `
  vec3 grainPos=chip ? local + vec3(floor(p.x-local.x+.5), p.y-local.y, p.z-local.z):p;
  float grainX=grainPos.x + grainPos.z*.18 + grainPos.y*(chip ? .24 : .54);
  float grainZ=grainPos.z + grainPos.x*.61 + grainPos.y*.12;
  float wave=sin(grainZ*1.78 + sin(grainX*4.2)) + .33*sin(grainZ*5.1-grainX*10.);
  vec2 bend=vec2(grainX-.72,grainZ*.36-.24);
  float curl=dot(bend,bend);
  float phase=grainX*72. + wave*1.5 + sin(grainX*9.7+grainZ*.47)*2.2;
  phase += 11.*sin(grainX*2.41+grainZ*.08)-19.*exp(-6.*curl);
  phase += 1.14*sin(grainX*33.-wave*.64)+.81*sin(grainX*56.+grainZ);
  float fine=sin(phase*2.36);
  float growth=pow(.5+.5*sin(phase+.2*fine),6.);
  float grain=.016*sin(phase*.54)+.007*fine-.049*growth;
  grain += .02*sin(phase*.027)+.009*sin(phase*.085);
  grain -= .16*exp(-225.*curl);
  grain *= 1.-.6*smoothstep(.9,2.9,fwidth(phase));
  color *= vec3(1.02,.99,.93) + grain*vec3(.75,1.2,1.65);
  color += vec3(.018,.008,.0);
`

const print = `
  color *= vec3(1.02,.97,.905);
  if(!chip) {
    float slash = p.x + p.z*.72;
    if(p.y>=-.001 && p.y<.0005) {
      if(slash < -2.04 || (slash > 2.3 && p.z<2.23)) color=vec3(.91,.18,.073);
      if(slash < -3.05 || (slash > 1.99 && slash < 2.15 && p.z<2.23)) color=vec3(.103,.097,.084);
      if(abs(p.x) > 2.48 && abs(p.x) < 2.51 && p.z < 2.31) color=vec3(.09);
      if(p.z > 2.31) {
        if(p.x+p.z*.36 < -.04) color=vec3(.075,.071,.066);
        else if(p.x+p.z*.36 < .12) color=vec3(.91,.12,.05);
        else if(p.x > 1.47 && fract(slash * 5.) < .32) color=vec3(.09);
      }
    }
    if(p.y<-.06 && p.y>-.2 && (p.x+p.z*.72)<-.2) color*=.35;
  }
`

const neon = `
  vec3 glow = mix(vec3(1.,.01,.42), vec3(.01,.93,1.),smoothstep(-1.6,1.6,p.x));
  if(chip) {
    bool led=finish.r>.87 && finish.g<.35 || finish.r<.3 && finish.g>.85;
    if(led) color=finish.rgb*1.36;
    color += pow(rim,.6)*mix(vec3(.04,.34,.44),vec3(.40,.07,.24),.5-N.x*.45);
    color += vec3(.16,.02,.08)*smoothstep(.93,1.,dot(N,normalize(vec3(-1.,0.,.24))));
  } else {
    if(p.y<-.17 && p.y>-.24) color=glow*(.6+.89*smoothstep(.0,.027,.038-abs(p.y+.204)));
    vec2 tile=fract(p.xz+vec2(.5,.65))-.5;
    vec2 d=abs(tile);
    float ring=max(d.x,d.y)+.414214*min(d.x,d.y);
    float radius=abs(ring-.346);
    if(p.y>=-.001 && p.z<2.28 && abs(p.x)<2.5 && p.z> -2.63) {
      color+=glow*.37*exp(-19.*radius);
      if(p.y>.029 && radius<.025) color=max(finish.rgb*1.36,glow*.86+vec3(.09));
      if(ring>.421 && p.y<.0005) {
        float line=min(abs(ring-.459), abs(min(d.x,d.y)-.028));
        color += glow*.32*(1.-smoothstep(.002,.012,line));
        if(length(d-.48)<.019) color=glow*1.7;
      }
    }
    if(max(abs(p.x)-2.32,abs(p.z)-2.43)>.205 && p.y>-.012 && p.y<-.005) color+=glow*.79;
  }
`

const toy = `
  color += vec3(.04,.02,.012) * key;
  color += vec3(.055,.075,.09)*max(0.,N.z);
  if(!chip && p.y<-.048) {
    float seam=abs(fract((abs(N.z)>.6?p.x:p.z) + (p.y<-.22?.0:.5))-.5);
    color*=.6+.4*smoothstep(.001,.013,seam);
  }
`

export const finishes: Record<Skin, string> = {
  classic: '',
  clean: '',
  nordic: wood,
  construct: print,
  cyber: neon,
  bricks: toy,
}
