import type { ReactNode } from "react"
import Link from "next/link"
import type { Metadata } from "next"
import { Navbar } from "@/components/navbar"
import { Footer } from "@/components/footer"

export const metadata: Metadata = {
  title: "Politika zasebnosti - LiftGO",
  description: "Politika zasebnosti storitve LiftGO.",
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-4">
      <h2 className="font-display text-2xl font-bold text-foreground">{title}</h2>
      {children}
    </div>
  )
}

function List({ title, items }: { title?: string; items: string[] }) {
  return (
    <div>
      {title && <p className="font-medium text-foreground">{title}</p>}
      <ul className="mt-2 list-outside list-disc space-y-1 pl-5">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b">
            {head.map((cell) => <th key={cell} scope="col" className="py-2 pr-4 font-semibold text-foreground">{cell}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row[0]} className="border-b align-top">
              {row.map((cell) => <td key={cell} className="py-2 pr-4">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const MAIL = <Link href="mailto:info@liftgo.net" className="text-primary underline">info@liftgo.net</Link>

/** New text needs a new version and hash in lib/privacy-policy.ts. */
export default function PrivacyPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="flex-1">
        <section className="py-20 lg:py-28">
          <div className="mx-auto max-w-3xl px-4 lg:px-8">
            <h1 className="font-display text-4xl font-bold text-foreground text-balance">
              Politika zasebnosti
            </h1>
            <p className="mt-4 text-muted-foreground">
              Zadnja posodobitev: 2. januar 2027
            </p>

            <div className="mt-12 space-y-10 text-muted-foreground">
              <Section title="1. Upravljavec osebnih podatkov">
                <div className="rounded-lg bg-muted p-4 text-sm">
                  <p className="font-semibold text-foreground">Liftgo d.o.o.</p>
                  <p>Kuraltova ulica 12, 4208 Šenčur, Slovenija</p>
                  <p>Matična številka: 9724346000</p>
                  <p>ID za DDV: SI24728381</p>
                  <p>E-pošta: info@liftgo.net</p>
                </div>
              </Section>

              <Section title="2. Katere podatke obdelujemo">
                <List title="Gost, ki odda povpraševanje brez računa" items={[
                  "e-poštni naslov in telefonska številka,",
                  "vrsta storitve, opis dela, kraj in morebitna opomba o lokaciji,",
                  "želeni termin, nujnost in proračun, če jih navede,",
                  "fotografije ali druge priloge, če jih doda,",
                  "čas oddaje in različica politike zasebnosti, ki je takrat veljala.",
                ]} />
                <p>
                  Prosimo, da v opis ne vpisujete telefonske številke, naslova ali drugih osebnih podatkov, ker opis
                  vidijo mojstri.
                </p>
                <List title="Registriran naročnik" items={[
                  "ime in priimek, e-poštni naslov, telefonska številka, kraj,",
                  "povpraševanja, ponudbe, sporočila, ocene in podatki o plačilih.",
                ]} />
                <List title="Mojster" items={[
                  "ime in priimek ali naziv podjetja, davčna in matična številka,",
                  "e-poštni naslov, telefonska številka, naslov sedeža,",
                  "dokazila o usposobljenosti, podatki za izplačila, ponudbe in ocene.",
                ]} />
                <List title="AI-pomočnik (Concierge)" items={["besedilo vprašanj in podatki, ki jih vanj vpišete."]} />
                <List title="Vsi obiskovalci" items={[
                  "tehnični podatki o napravi, brskalniku, obiskanih straneh in napakah ter IP-naslov v obsegu, potrebnem za delovanje in zaščito pred zlorabami.",
                ]} />
              </Section>

              <Section title="3. Zakaj jih obdelujemo in na kakšni podlagi">
                <Table head={["Namen", "Pravna podlaga"]} rows={[
                  ["Sprejem povpraševanja, iskanje mojstra, posredovanje ponudb", "ukrepi pred sklenitvijo pogodbe na vašo zahtevo in izvajanje pogodbe, člen 6(1)(b) GDPR"],
                  ["Uporabniški račun, sporočila, plačila", "izvajanje pogodbe, člen 6(1)(b) GDPR"],
                  ["Računi in davčne evidence", "zakonska obveznost, člen 6(1)(c) GDPR"],
                  ["Varnost, preprečevanje zlorab, odprava napak", "zakoniti interes, člen 6(1)(f) GDPR"],
                  ["Preverjanje usposobljenosti mojstrov in preprečevanje zlorab, tudi s certifikati, ki jih mojster naloži", "zakoniti interes, člen 6(1)(f) GDPR"],
                  ["Analitika in snemanje uporabe strani", "privolitev, člen 6(1)(a) GDPR"],
                  ["Trženjska sporočila", "privolitev, člen 6(1)(a) GDPR"],
                ]} />
                <p>
                  Naš zakoniti interes pri preverjanju mojstrov je, da delo ponujajo usposobljeni izvajalci in da
                  naročnike zaščitimo pred lažnim predstavljanjem. Obdelavi na podlagi zakonitega interesa lahko kadar
                  koli ugovarjate: pišite na {MAIL}.
                </p>
                <p>Za oddajo povpraševanja privolitve ne potrebujemo. Ta politika je dostopna v nogi domače strani.</p>
              </Section>

              <Section title="4. Kdo vidi vaše podatke">
                <List title="Mojstri" items={[
                  "Pred sprejemom ponudbe vidijo naslov in opis dela, kraj, kategorijo, nujnost, termin, proračun ter čas in stanje povpraševanja.",
                  "Vaše e-pošte, telefonske številke, opombe o lokaciji in prilog pred tem ne vidijo.",
                  "Kontakt lahko dobi samo mojster, čigar ponudbo ste sprejeli.",
                ]} />
                <p>
                  <span className="font-medium text-foreground">Skrbniki LiftGO</span> vidijo celotno povpraševanje,
                  kadar je to potrebno za obdelavo, pomoč uporabnikom ali preprečevanje zlorab.
                </p>
                <p>
                  <span className="font-medium text-foreground">Priloge povpraševanj, ponudb in sporočil</span> so
                  shranjene na naslovu, ki je dostopen vsakomur, ki ima neposredno povezavo. Povezave ne objavljamo.
                  Prosimo, ne nalagajte osebnih dokumentov.
                </p>
                <p>
                  <span className="font-medium text-foreground">Certifikati mojstrov</span> so shranjeni ločeno, v
                  zasebni shrambi. Vidita jih samo mojster, ki jih je naložil, in pooblaščeni aktivni skrbnik LiftGO.
                  Ponudnik shrambe Supabase jih obdeluje za nas po pogodbi. Certifikati nimajo javnih povezav, niso v
                  javnem predpomnilniku in jih ne pošiljamo sistemom umetne inteligence. Mojster lahko osebne podatke,
                  ki za dokazovanje usposobljenosti niso potrebni, pred nalaganjem prekrije.
                </p>
              </Section>

              <Section title="5. Ponudniki, ki obdelujejo podatke za nas">
                <Table head={["Ponudnik", "Namen", "Podatki"]} rows={[
                  ["Supabase", "baza podatkov, prijava, datoteke", "vsi podatki iz točke 2"],
                  ["Vercel", "gostovanje, statistika obiska in hitrosti", "tehnični podatki, podatki v prenosu"],
                  ["Resend", "pošiljanje e-pošte", "e-poštni naslov, vsebina sporočila"],
                  ["Anthropic", "AI-pomočnik in druge funkcije AI", "besedilo in slike, ki jih pošljete funkcijam AI, in podatki povpraševanja"],
                  ["OpenAI", "iskanje podobnih vsebin in rezervni ponudnik za funkcije AI", "besedilo in slike, ki jih pošljete funkcijam AI, besedilo povpraševanj, ponudb in sporočil"],
                  ["Upstash", "čakalna vrsta opravil, omejevanje zlorab", "podatki, potrebni za opravilo, tudi e-poštni naslov"],
                  ["Stripe", "plačila in naročnine", "podatki o plačilu"],
                  ["Sentry", "odkrivanje napak, snemanje dela sej", "tehnični podatki, potek uporabe strani"],
                  ["PostHog", "analitika uporabe", "obiskane strani, dejanja na strani"],
                  ["Google", "Analytics, prijava z Google računom, zemljevidi", "podatki o obisku, podatki računa ob prijavi, vpisani kraj"],
                  ["Google (Gemini)", "rezervni ponudnik za funkcije AI", "besedilo, ki ga vpišete, in podatki povpraševanja"],
                ]} />
                <p>
                  Nekateri ponudniki podatke obdelujejo zunaj Evropskega gospodarskega prostora. V tem primeru
                  uporabljamo ustrezne zaščitne ukrepe, na primer sklep o ustreznosti ali standardne pogodbene
                  klavzule.
                </p>
                <p>Podatkov ne prodajamo.</p>
              </Section>

              <Section title="6. Kako dolgo jih hranimo">
                <Table head={["Podatki", "Rok"]} rows={[
                  ["Odprto povpraševanje brez sprejete ponudbe", "po 30 dneh ga prekličemo; vsaj 7 dni prej vas obvestimo po e-pošti in ga lahko podaljšate za 30 dni"],
                  ["Preklicano povpraševanje gosta brez ponudbe", "90 dni po preklicu"],
                  ["Preklicano povpraševanje gosta s ponudbo, ki ni bila izvedena", "180 dni po preklicu"],
                  ["Povpraševanje in drugi podatki o izvedeni storitvi", "3 leta po zaključku storitve, tudi če plačilo ni potekalo prek LiftGO"],
                  ["Naložene priloge, ki niso bile uporabljene", "7 dni po nalaganju"],
                  ["Zapisi o poslani e-pošti, ki niso povezani z računom ali povpraševanjem", "90 dni"],
                  ["Računi in davčne evidence", "10 let"],
                  ["Seja AI-pomočnika", "poteče po 24 urah, nato jo izbriše dnevno opravilo"],
                  ["Podatki računa", "do izbrisa računa, nato v skladu z zgornjimi roki"],
                  ["Certifikati mojstrov", "med veljavnostjo in sodelovanjem, nato praviloma največ 30 dni; zamenjane, umaknjene ali zavrnjene odstranimo najpozneje v 30 dneh"],
                  ["Drugi podatki mojstra", "do prenehanja sodelovanja in še 5 let"],
                ]} />
                <p>
                  Povpraševanja ne prekličemo, če glede njega poteka dogovor, izvedba ali spor. Skupaj s povpraševanjem
                  izbrišemo tudi njegove priloge in zapise o poslani e-pošti. Mojster lahko svoj certifikat kadar koli
                  izbriše sam.
                </p>
                <p>
                  Dlje hranimo samo podatke, ki jih potrebujemo zaradi zakonske obveznosti, pravnih zahtevkov, odprtega
                  spora, nedokončanega plačila, sprejete ponudbe, varnostnega incidenta ali zahteve za uveljavljanje
                  vaših pravic, in samo toliko časa, kolikor je za to potrebno.
                </p>
                <p>
                  Izbrisani podatki iz baze lahko ostanejo v varnostnih kopijah še največ 28 dni. V tem času jih ne
                  uporabljamo, razen če je treba po okvari obnoviti celotno bazo.
                </p>
              </Section>

              <Section title="7. Vaše pravice">
                <p>
                  Imate pravico do dostopa, popravka, izbrisa, omejitve obdelave, prenosljivosti in ugovora. Privolitev
                  lahko kadar koli prekličete, kar ne vpliva na obdelavo pred preklicem.
                </p>
                <p>
                  <span className="font-medium text-foreground">Izbris za goste.</span> Pišite na {MAIL} z naslova, s
                  katerega ste oddali povpraševanje, in navedite storitev in približen datum. Če pišete z drugega
                  naslova, vas bomo prosili za dodatno potrditev. Odgovorimo najpozneje v enem mesecu. Podatke, ki jih
                  moramo hraniti po zakonu, obdržimo do izteka roka.
                </p>
                <p>
                  Pritožbo lahko vložite pri Informacijskem pooblaščencu RS,{" "}
                  <a href="https://www.ip-rs.si" target="_blank" rel="noopener noreferrer" className="text-primary underline">
                    www.ip-rs.si
                  </a>.
                </p>
              </Section>

              <Section title="8. Piškotki in podobne tehnologije">
                <List items={[
                  "Nujni: prijava, varnost in delovanje strani, tudi seja AI-pomočnika.",
                  "Analitični: Google Analytics, PostHog, statistika obiska in hitrosti pri Vercelu ter snemanje sej v Sentryju. Uporabljamo jih samo z vašo privolitvijo.",
                ]} />
                <p>
                  Izbiro lahko kadar koli spremenite prek povezave »Nastavitve piškotkov« v nogi domače strani. Če privolitev
                  prekličete, analitiko takoj ustavimo in njene identifikatorje izbrišemo iz vašega brskalnika. Vaš
                  odgovor na vprašanje o piškotkih hranimo eno leto.
                </p>
              </Section>

              <Section title="9. Umetna inteligenca">
                <p>
                  AI-pomočnik odgovarja samodejno in se lahko zmoti. Povpraševanja ne odda sam: oddate ga vi. O izbiri
                  mojstra odločate vi.
                </p>
              </Section>

              <Section title="10. Varnost">
                <p>Prenos podatkov je šifriran. Dostop do podatkov je omejen glede na vlogo uporabnika.</p>
              </Section>

              <Section title="11. Spremembe">
                <p>
                  Vsaka različica ima datum in oznako. O bistvenih spremembah vas obvestimo na strani ali po e-pošti.
                </p>
              </Section>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  )
}
