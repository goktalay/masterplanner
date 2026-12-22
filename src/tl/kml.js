'use strict';

// Google Earth canlı izleme KML'leri (httpserver.cs: network.kml, location.kml, wps.kml)
const x = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const doc = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n${body}\n</kml>`;
const f = (v, d = 0) => (Number.isFinite(v) ? v : d);

function network(base) {
  const link = (name, file, fly, refresh) => `<NetworkLink><name>${x(name)}</name><open>1</open><refreshVisibility>0</refreshVisibility><flyToView>${fly}</flyToView><Link><href>${x(`${base}/${file}`)}</href>${refresh ? `<refreshMode>onInterval</refreshMode><refreshInterval>${refresh}</refreshInterval>` : ''}</Link></NetworkLink>`;
  return doc(`<Folder><name>Master Planner</name><open>1</open>${link('Vehicle', 'location.kml', 1, 1)}${link('Mission', 'wps.kml', 0, 10)}</Folder>`);
}
// list: [{ name, lat, lon, altMsl, heading, roll, pitch }]
function location(list) {
  const v = list.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat || p.lon));
  const look = v[0] ? `<LookAt><longitude>${v[0].lon}</longitude><latitude>${v[0].lat}</latitude><altitude>${f(v[0].altMsl)}</altitude><heading>${f(v[0].heading)}</heading><tilt>80</tilt><range>50</range><altitudeMode>absolute</altitudeMode></LookAt>` : '';
  return doc(`<Document>${look}${v.map((p) => `<Placemark><name>${x(p.name)} ${f(p.altMsl).toFixed(1)} m</name><visibility>1</visibility><Model><altitudeMode>absolute</altitudeMode><Location><longitude>${p.lon}</longitude><latitude>${p.lat}</latitude><altitude>${Math.max(0.01, f(p.altMsl))}</altitude></Location><Orientation><heading>${f(p.heading)}</heading><tilt>${-f(p.pitch)}</tilt><roll>${-f(p.roll)}</roll></Orientation><Scale><x>2</x><y>2</y><z>2</z></Scale><Link><href>block_plane_0.dae</href></Link></Model></Placemark>`).join('')}</Document>`);
}
// pts: [{ name, lat, lon, alt }] (alt: deniz seviyesinden, m)
function waypoints(pts) {
  const coords = pts.map((p) => `${p.lon},${p.lat},${f(p.alt)}`).join(' '); const line = (id, col, mode, extra) => `<Style id="${id}"><LineStyle><color>${col}</color><width>4</width></LineStyle></Style><Placemark><name>${extra}</name><styleUrl>#${id}</styleUrl><LineString><tessellate>1</tessellate><altitudeMode>${mode}</altitudeMode><coordinates>${coords}</coordinates></LineString></Placemark>`;
  return doc(`<Document>${pts.map((p) => `<Placemark><name>${x(p.name)}</name><Point><altitudeMode>absolute</altitudeMode><coordinates>${p.lon},${p.lat},${f(p.alt)}</coordinates></Point></Placemark>`).join('')}${pts.length > 1 ? line('air', 'ff00ffff', 'absolute', 'WPs') + line('ground', '7f00ffff', 'clampToGround', 'WPs ground') : ''}</Document>`);
}
module.exports = { network, location, waypoints };
