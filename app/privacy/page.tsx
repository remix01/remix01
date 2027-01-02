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
                  ["Funkcije umetne inteligence (AI), ki jih zaženete sami, na primer AI-pomočnik, opis dela ali analiza slike", "ukrepi na vašo zahtevo in izvajanje pogodbe, člen 6(1)(b) GDPR"],
                  ["Samodejno iskanje podobnih vsebin z AI, presoja poslovnih kontaktov mojstrov z AI, pomoč skrbnikom pri analizi sporov", "zakoniti interes, člen 6(1)(f) GDPR"],
                  ["Analitika in snemanje uporabe strani", "privolitev, člen 6(1)(a) GDPR"],
                  ["Trženjska sporočila", "privolitev, člen 6(1)(a) GDPR"],
                ]} />
                <p>
                  Naš zakoniti interes pri uporabi AI je, da lažje najdemo ustrezne vsebine, preverimo kakovost poslovnih
                  kontaktov in hitreje obravnavamo spore. Obdelavi na podlagi zakonitega interesa lahko kadar koli
                  ugovarjate: pišite na {MAIL}.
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
                  <span className="font-medium text-foreground">Priloge</span> so shranjene na naslovu, ki je dostopen
                  vsakomur, ki ima neposredno povezavo. Povezave ne objavljamo. Prosimo, ne nalagajte osebnih
                  dokumentov.
                </p>
              </Section>

              <Section title="5. Ponudniki, ki obdelujejo podatke za nas">
                <Table head={["Ponudnik", "Namen", "Podatki"]} rows={[
                  ["Supabase", "baza podatkov, prijava, datoteke", "vsi podatki iz točke 2"],
                  ["Vercel", "gostovanje, statistika obiska in hitrosti", "tehnični podatki, podatki v prenosu"],
                  ["Resend", "pošiljanje e-pošte", "e-poštni naslov, vsebina sporočila"],
                  ["Anthropic", "AI-pomočnik, druge funkcije AI, presoja poslovnih kontaktov, analiza sporov", "besedilo in slike, ki jih pošljete funkcijam AI, podatki povpraševanj in ponudb, naziv, kraj, opis in ocena mojstra, pri sporu tudi imena in sporočila strank"],
                  ["OpenAI", "iskanje podobnih vsebin in rezervni ponudnik za funkcije AI", "besedilo, ki ga vpišete, besedilo povpraševanj, ponudb in sporočil, opis mojstra, pri analizi spora tudi imena strank"],
                  ["Upstash", "čakalna vrsta opravil, omejevanje zlorab", "podatki, potrebni za opravilo, tudi e-poštni naslov"],
                  ["Stripe", "plačila, naročnine in, ko bodo na voljo, izplačila mojstrom", "podatki o plačilu, e-poštni naslov in oznaka uporabnika; podatke za izplačila mojster vnese neposredno pri Stripu"],
                  ["Sentry", "odkrivanje napak, snemanje dela sej", "tehnični podatki, potek uporabe strani"],
                  ["PostHog", "analitika uporabe", "obiskane strani, dejanja na strani"],
                  ["Google", "Analytics, prijava z Google računom, zemljevidi", "podatki o obisku, podatki računa ob prijavi, vpisani kraj"],
                  ["Google (Gemini)", "rezervni ponudnik za iskanje podobnih vsebin in za analize, ki jih zaženejo skrbniki LiftGO", "besedilo, ki ga vpišete, besedilo povpraševanj, ponudb in sporočil, opis mojstra, pri analizi spora tudi imena strank"],
                  ["Slack", "interna obvestila skrbnikom LiftGO", "oznaka naloge ali uporabnika, ime naročnika in mojstra ob sprejemu ponudbe, opis napake ali zlorabe"],
                ]} />
                <p>
                  Stripe podatke za preverjanje identitete, preprečevanje prevar in izpolnjevanje svojih zakonskih
                  obveznosti obdeluje kot samostojni upravljavec, po svoji politiki zasebnosti.
                </p>
                <p>
                  Nekateri ponudniki lahko podatke obdelujejo zunaj Evropskega gospodarskega prostora, tudi v ZDA.
                  Njihove pogodbe o obdelavi podatkov določajo to podlago za prenos:
                </p>
                <Table head={["Ponudnik", "Podlaga za prenos"]} rows={[
                  ["Supabase, Vercel, Resend, Anthropic", "standardne pogodbene klavzule"],
                  ["OpenAI", "podatke iz Evropskega gospodarskega prostora obdeluje OpenAI Ireland Limited; za prenose drugam veljajo standardne pogodbene klavzule ali sklep o ustreznosti"],
                  ["Stripe, Sentry, Upstash, Google (Analytics in Gemini)", "Okvir za varstvo podatkov EU–ZDA; če ga ni mogoče uporabiti, standardne pogodbene klavzule"],
                  ["PostHog", "Okvir za varstvo podatkov EU–ZDA in standardne pogodbene klavzule"],
                  ["Slack", "Okvir za varstvo podatkov EU–ZDA, zavezujoča poslovna pravila ali standardne pogodbene klavzule"],
                ]} />
                <p>
                  Standardne pogodbene klavzule je sprejela Evropska komisija. Okvir za varstvo podatkov EU–ZDA temelji
                  na njenem sklepu o ustreznosti in velja za družbe, ki so vanj vključene. Za kopijo zaščitnih ukrepov
                  ali pojasnilo o posamezni storitvi pišite na {MAIL}.
                </p>
                <p>Podatkov ne prodajamo.</p>
              </Section>

              <Section title="6. Kako dolgo jih hranimo">
                <Table head={["Podatki", "Rok"]} rows={[
                  ["Povpraševanje gosta brez ponudbe", "90 dni po preklicu"],
                  ["Povpraševanje gosta s ponudbo, ki ni bila izvedena", "180 dni po preklicu"],
                  ["Povpraševanje s plačano storitvijo", "3 leta po zaključku storitve"],
                  ["Računi in davčne evidence", "10 let"],
                  ["Seja AI-pomočnika (Concierge)", "poteče po 24 urah, nato jo izbriše dnevno opravilo"],
                  ["Pogovori prijavljenih uporabnikov z drugimi pomočniki AI", "do izbrisa računa ali vaše zahteve za izbris"],
                  ["Dnevnik uporabe AI, ki lahko vsebuje del vprašanja", "90 dni, nato ga izbriše tedensko opravilo"],
                  ["Podatki računa", "do izbrisa računa, nato v skladu z zgornjimi roki"],
                  ["Podatki mojstra", "do prenehanja sodelovanja in še 5 let"],
                ]} />
                <p>
                  Odprto povpraševanje hranimo, dokler ni preklicano ali zaključeno. Po izteku roka
                  povpraševanja izbrišemo ročno ali prej na vašo zahtevo, skupaj s prilogami in zapisi o poslani e-pošti.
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
                  Vsaka različica ima datum. Novo različico objavimo na tej strani.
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
