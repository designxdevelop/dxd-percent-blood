#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 color;
uniform vec3 sampleState; // fill fraction, seconds, displacement at the wall

float hash(vec2 p) {
    vec3 a = fract(p.xyx * vec3(.1031,.1030,.0973));
    a += dot(a, a.yzx + 33.33);
    return fract((a.x+a.y)*a.z);
}

void main() {
    // Screen coordinates stay level with gravity. The printed mask tilts around them.
    vec2 p = vec2(v_uv.x,1.0-v_uv.y)*vec2(280.,330.);
    float fill = sampleState.x, t = sampleState.y, tilt = sampleState.z;
    float x = (p.x-140.)/110.;
    float wave = 4.3*sin(3.8*x+1.9*t)+2.1*sin(6.3*x-2.4*t);
    wave += tilt*(x+.18*sin(4.*x-3.*t));
    // Taper the ends of the scale to follow the narrow shoulders of the bag.
    float surface = mix(297.,44.,fill) + 23.*(1.-smoothstep(0.,.06,fill))
                  - 34.*smoothstep(.96,1.,fill) + wave*smoothstep(0.,.045,min(fill,1.-fill));
    float depth = p.y-surface;
    vec3 ink = vec3(.048,.036,.04);
    if (fill <= 0.) { color = vec4(ink,1.); return; }

    // A second, slower wave shows through the leading edge.
    float back = depth+5.+4.*sin(4.5*x-1.1*t)-.32*tilt*x;
    vec3 c = mix(ink,vec3(.49,.045,.095),smoothstep(-1.,1.,back));
    float grain = hash(floor(p*1.5));
    if (depth > -1.) {
        float swirl = sin(p.y*.046+1.3*t+sin(6.*x+t))+sin(9.*x-t+p.y*.024);
        float light = .72+.07*swirl-.32*smoothstep(10.,280.,depth);
        vec3 red = mix(vec3(.42,.012,.082),vec3(1.,.135,.22),light);
        red += vec3(.18,.045,.03)*exp(-max(0.,depth)*.085);
        // Screen-printed dots darken the edges and the denser bottom of the bag.
        vec2 dots = fract(mat2(.82,.57,-.57,.82)*p/4.2)-.5;
        float radius = .06+.16*smoothstep(.48,1.2,abs(x))+.1*(1.-light);
        red *= .28+.72*smoothstep(radius-.06,radius+.06,length(dots));
        red += vec3(.32,.26,.18)*(1.-smoothstep(0.,2.4,abs(depth-1.)));
        c = mix(c,red,smoothstep(-1.,.7,depth));
    }
    // One rising bubble per drifting cell, with a dark rim and a small reflection.
    for (int i=0; i<2; ++i) {
        float layer = float(i);
        vec2 cell = vec2(47.+16.*layer,68.+27.*layer);
        vec2 q = p+vec2(22.*layer+3.*sin(t+p.y*.035)+tilt*.2,t*(12.+8.*layer));
        vec2 id = floor(q/cell);
        float seed = hash(id+layer);
        vec2 d = mod(q,cell)-cell*(.18+.64*vec2(seed,hash(id+23.)));
        float r = 1.7+seed*seed*(3.4+2.*layer);
        float rim = length(d)-r;
        float visible = smoothstep(-2.,5.,depth);
        c *= 1.-.63*visible*(1.-smoothstep(-.7,.6,rim));
        c += visible*vec3(.75,.28,.25)*(1.-smoothstep(.1,1.15,abs(rim)))*(.5-.45*d.y/r);
        c += visible*vec3(.95,.72,.58)*(1.-smoothstep(.2,1.25,length(d+vec2(.35,.4)*r)));
    }
    color = vec4(c*(.85+.25*grain)*step(.035,grain),1.);
}
