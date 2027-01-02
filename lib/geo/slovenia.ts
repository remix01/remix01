/**
 * Locations in the database are free text ("Kranj", "4208 ŠENČUR"); lat/lng are
 * empty. This module turns such text into approximate coordinates without a
 * network call. Precision is that of the town centre (a few km), which is
 * enough for service radii of 25 km and more.
 */

export interface Coordinates {
  lat: number
  lng: number
}

// name, main postal code, lat, lng
const TOWNS: ReadonlyArray<readonly [string, number, number, number]> = [
  ['Ljubljana', 1000, 46.0569, 14.5058],
  ['Medvode', 1215, 46.1394, 14.4111],
  ['Vodice', 1217, 46.1661, 14.4942],
  ['Komenda', 1218, 46.2036, 14.5397],
  ['Mengeš', 1234, 46.1642, 14.5703],
  ['Trzin', 1236, 46.1342, 14.5611],
  ['Kamnik', 1241, 46.2258, 14.6121],
  ['Domžale', 1230, 46.1381, 14.5978],
  ['Lukovica', 1225, 46.1694, 14.6906],
  ['Moravče', 1251, 46.1367, 14.7450],
  ['Litija', 1270, 46.0586, 14.8222],
  ['Grosuplje', 1290, 45.9556, 14.6589],
  ['Ivančna Gorica', 1295, 45.9383, 14.8044],
  ['Škofljica', 1291, 45.9833, 14.5767],
  ['Ig', 1292, 45.9606, 14.5289],
  ['Ribnica', 1310, 45.7386, 14.7275],
  ['Kočevje', 1330, 45.6431, 14.8594],
  ['Velike Lašče', 1315, 45.8322, 14.6361],
  ['Dobrova', 1356, 46.0547, 14.4172],
  ['Horjul', 1354, 46.0236, 14.2992],
  ['Vrhnika', 1360, 45.9661, 14.2936],
  ['Borovnica', 1353, 45.9181, 14.3642],
  ['Brezovica', 1351, 46.0225, 14.4150],
  ['Logatec', 1370, 45.9144, 14.2289],
  ['Cerknica', 1380, 45.7964, 14.3633],
  ['Stari Trg pri Ložu', 1386, 45.7139, 14.4694],
  ['Zagorje ob Savi', 1410, 46.1342, 14.9978],
  ['Trbovlje', 1420, 46.1550, 15.0533],
  ['Hrastnik', 1430, 46.1461, 15.0844],
  ['Maribor', 2000, 46.5547, 15.6459],
  ['Hoče', 2311, 46.4967, 15.6478],
  ['Ruše', 2342, 46.5394, 15.5158],
  ['Lovrenc na Pohorju', 2344, 46.5406, 15.3931],
  ['Lenart v Slovenskih goricah', 2230, 46.5761, 15.8314],
  ['Pesnica', 2211, 46.6069, 15.6767],
  ['Šentilj', 2212, 46.6817, 15.6481],
  ['Duplek', 2241, 46.5103, 15.7547],
  ['Ptuj', 2250, 46.4200, 15.8700],
  ['Kidričevo', 2325, 46.4036, 15.7911],
  ['Ormož', 2270, 46.4114, 16.1544],
  ['Slovenska Bistrica', 2310, 46.3928, 15.5744],
  ['Rače', 2327, 46.4519, 15.6814],
  ['Majšperk', 2322, 46.3517, 15.7336],
  ['Radlje ob Dravi', 2360, 46.6147, 15.2264],
  ['Dravograd', 2370, 46.5881, 15.0192],
  ['Slovenj Gradec', 2380, 46.5103, 15.0806],
  ['Ravne na Koroškem', 2390, 46.5431, 14.9692],
  ['Prevalje', 2391, 46.5467, 14.9208],
  ['Mežica', 2392, 46.5214, 14.8522],
  ['Črna na Koroškem', 2393, 46.4703, 14.8497],
  ['Celje', 3000, 46.2309, 15.2604],
  ['Vojnik', 3212, 46.2931, 15.3022],
  ['Šentjur', 3230, 46.2175, 15.3975],
  ['Šmarje pri Jelšah', 3240, 46.2269, 15.5181],
  ['Rogaška Slatina', 3250, 46.2375, 15.6397],
  ['Rogatec', 3252, 46.2294, 15.7003],
  ['Laško', 3270, 46.1544, 15.2356],
  ['Žalec', 3310, 46.2519, 15.1650],
  ['Prebold', 3312, 46.2369, 15.0925],
  ['Polzela', 3313, 46.2800, 15.0739],
  ['Vransko', 3305, 46.2439, 14.9517],
  ['Velenje', 3320, 46.3592, 15.1103],
  ['Šoštanj', 3325, 46.3800, 15.0486],
  ['Mozirje', 3330, 46.3394, 14.9633],
  ['Slovenske Konjice', 3210, 46.3369, 15.4258],
  ['Zreče', 3214, 46.3786, 15.3786],
  ['Kozje', 3260, 46.0750, 15.5603],
  ['Kranj', 4000, 46.2389, 14.3556],
  ['Cerklje na Gorenjskem', 4207, 46.2542, 14.4886],
  ['Šenčur', 4208, 46.2456, 14.4197],
  ['Naklo', 4202, 46.2744, 14.3178],
  ['Preddvor', 4205, 46.3025, 14.4225],
  ['Škofja Loka', 4220, 46.1656, 14.3061],
  ['Železniki', 4228, 46.2264, 14.1722],
  ['Žiri', 4226, 46.0428, 14.1072],
  ['Gorenja vas', 4224, 46.1072, 14.1481],
  ['Radovljica', 4240, 46.3444, 14.1744],
  ['Bled', 4260, 46.3692, 14.1136],
  ['Bohinjska Bistrica', 4264, 46.2769, 13.9547],
  ['Jesenice', 4270, 46.4306, 14.0669],
  ['Kranjska Gora', 4280, 46.4842, 13.7894],
  ['Tržič', 4290, 46.3633, 14.3106],
  ['Žirovnica', 4274, 46.4047, 14.1400],
  ['Nova Gorica', 5000, 45.9558, 13.6483],
  ['Šempeter pri Gorici', 5290, 45.9275, 13.6378],
  ['Brda', 5212, 45.9989, 13.5264],
  ['Tolmin', 5220, 46.1828, 13.7331],
  ['Kobarid', 5222, 46.2475, 13.5789],
  ['Bovec', 5230, 46.3378, 13.5522],
  ['Idrija', 5280, 46.0028, 14.0306],
  ['Cerkno', 5282, 46.1256, 13.9817],
  ['Ajdovščina', 5270, 45.8867, 13.9092],
  ['Vipava', 5271, 45.8467, 13.9631],
  ['Koper', 6000, 45.5481, 13.7302],
  ['Ankaran', 6280, 45.5786, 13.7361],
  ['Izola', 6310, 45.5369, 13.6619],
  ['Portorož', 6320, 45.5144, 13.5906],
  ['Piran', 6330, 45.5283, 13.5683],
  ['Sežana', 6210, 45.7092, 13.8736],
  ['Divača', 6215, 45.6847, 13.9703],
  ['Komen', 6223, 45.8153, 13.7483],
  ['Postojna', 6230, 45.7744, 14.2136],
  ['Pivka', 6257, 45.6794, 14.1967],
  ['Ilirska Bistrica', 6250, 45.5675, 14.2464],
  ['Novo mesto', 8000, 45.8042, 15.1689],
  ['Trebnje', 8210, 45.9044, 15.0114],
  ['Mirna', 8233, 45.9550, 15.0622],
  ['Žužemberk', 8360, 45.8339, 14.9292],
  ['Dolenjske Toplice', 8350, 45.7569, 15.0594],
  ['Šentjernej', 8310, 45.8400, 15.3361],
  ['Škocjan', 8275, 45.9067, 15.2911],
  ['Krško', 8270, 45.9592, 15.4922],
  ['Brežice', 8250, 45.9033, 15.5911],
  ['Sevnica', 8290, 46.0086, 15.3158],
  ['Metlika', 8330, 45.6472, 15.3142],
  ['Črnomelj', 8340, 45.5711, 15.1889],
  ['Semič', 8333, 45.6461, 15.1822],
  ['Murska Sobota', 9000, 46.6625, 16.1664],
  ['Beltinci', 9231, 46.6053, 16.2406],
  ['Lendava', 9220, 46.5622, 16.4514],
  ['Ljutomer', 9240, 46.5208, 16.1975],
  ['Gornja Radgona', 9250, 46.6733, 15.9925],
  ['Radenci', 9252, 46.6475, 16.0442],
  ['Puconci', 9201, 46.7067, 16.1564],
]

/** "4208 ŠENČUR" and "Šenčur pri Kranju, Slovenija" → comparable text */
export function normalizeCity(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/\b(si-?)?\d{4}\b/g, ' ')
    .replace(/\bslovenija\b/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim()
}

interface Town {
  name: string
  point: Coordinates
}

const BY_NAME = new Map<string, Town>()
const BY_POSTAL = new Map<number, Town>()
for (const [name, postal, lat, lng] of TOWNS) {
  const town = { name, point: { lat, lng } }
  BY_NAME.set(normalizeCity(name), town)
  BY_POSTAL.set(postal, town)
}

// Foreign postal codes look like ours: "1000 Bruselj, Belgija" is not Ljubljana
const FOREIGN_COUNTRY = new RegExp(
  `\\b(${[
    'hrvaska|croatia|avstrija|austria|italija|italy|madzarska|hungary|nemcija|germany|svica|switzerland|liechtenstein',
    'ceska|ceska republika|cesko|czechia|czech republic|slovaska|slovakia|poljska|poland|romunija|romania|bolgarija|bulgaria',
    'srbija|serbia|bosna|bosna in hercegovina|bih|bosnia and herzegovina|crna gora|montenegro|severna makedonija|north macedonia|kosovo|albanija|albania|grcija|greece',
    'belgija|belgium|nizozemska|netherlands|luksemburg|luxembourg|francija|france|spanija|spain|portugalska|portugal|danska|denmark|svedska|sweden|norveska|norway|finska|finland',
    'irska|ireland|velika britanija|united kingdom|ukrajina|ukraine|turcija|turkey',
  ].join('|')})$`
)

const FOREIGN_CODE = [
  'hr|at|it|hu|de|ch|li|cz|sk|pl|ro|bg|rs|ba|me|mk|xk|al|gr|be|nl|lu|fr|es|pt|dk|se|no|fi|ie|gb|uk|ua|tr',
  'hrv|aut|ita|hun|deu|cze|svk|srb',
].join('|')
const ONLY_CODE = new RegExp(`^(${FOREIGN_CODE})$`)
// Without a comma only capitals count ("Jesenice CZ"); "CZ-26601" is a postal code abroad
const CODE_IN_TEXT = new RegExp(`\\s(${FOREIGN_CODE.toUpperCase()})\\s*$|\\b(${FOREIGN_CODE.toUpperCase()})-\\s?\\d{4,5}\\b`)

/** "Dunajska cesta 5, 1000 Ljubljana", "Ljubljana - Šiška" → their parts */
const partsOf = (value: string) => value.split(/[,;/()]|\s[-–]\s/)

/** The country may stand in any part: "Jesenice, Češka", "Češka, Jesenice", "Jesenice, CZ". */
export const namesForeignCountry = (value: string) =>
  [value, ...partsOf(value)].some((part) => {
    const text = normalizeCity(part)
    return FOREIGN_COUNTRY.test(text) || ONLY_CODE.test(text) || CODE_IN_TEXT.test(part)
  })

function townByPostal(postal: number): Town | undefined {
  // Delivery offices of the big cities: 1101–1133 Ljubljana, 2101–2116 Maribor, ...
  const main = postal > 1000 && postal < 1200 ? 1000 : postal > 2000 && postal < 2200 ? 2000 : postal
  return BY_POSTAL.get(postal) ?? BY_POSTAL.get(main)
}

function townByName(value: string): Town | undefined {
  // Last part first because an address ends with the town
  for (const part of [value, ...partsOf(value).reverse()]) {
    const found = BY_NAME.get(normalizeCity(part))
    if (found) return found
  }
}

function findTown(value: string | null | undefined): Town | undefined {
  if (!value || namesForeignCountry(value)) return undefined

  // A postal code stands before the town and decides between towns of the same name.
  // Elsewhere four digits may be a house number, so there the name goes first.
  const leading = Number(value.match(/(?:^|[,;/(])\s*(?:si-?\s?)?([1-9]\d{3})\b/i)?.[1])
  const anywhere = Number(value.match(/\b[1-9]\d{3}\b/)?.[0])
  return townByPostal(leading) ?? townByName(value) ?? townByPostal(anywhere)
}

/** Coordinates of a Slovenian town, or null when the text is not recognised. */
export function locateCity(value: string | null | undefined): Coordinates | null {
  return findTown(value)?.point ?? null
}

/**
 * The town when the text names it, with its proper spelling. Null for a village known only by
 * its postal code ("4208 Voklo"), whose own name must not be replaced by that of the post office.
 */
export function knownTown(value: string | null | undefined): Town | null {
  const town = findTown(value)
  return town && townByName(value!) === town ? town : null
}

export function toCoordinates(lat: unknown, lng: unknown): Coordinates | null {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return null
  const point = { lat: Number(lat), lng: Number(lng) }
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return null
  // 0,0 is what an empty form sends, not a place in Slovenia
  if (point.lat === 0 && point.lng === 0) return null
  return point
}

export function distanceKm(a: Coordinates, b: Coordinates): number {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}
