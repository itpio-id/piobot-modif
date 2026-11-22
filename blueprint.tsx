import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import './blueprint.css'

const workflows = [
  {
    key: 'check',
    name: 'PioCheck',
    role: 'Admin ITPIO · pemeriksa manusia',
    problem: 'Delegasi atau ACC yang keliru sulit dilacak jika hanya tersimpan dalam percakapan.',
    prompt: 'PioBot, cek lagi tugas yang saya delegasikan hari ini dan tandai keputusan yang perlu ditinjau Owner.',
    steps: [
      ['PioCheck', 'Beri arahan lewat chat', 'PioCheck masuk dengan akses admin dan mendelegasikan pekerjaan dalam lingkupnya.'],
      ['PioBot', 'Periksa dan catat', 'Catat instruksi, siapa yang memberi arahan, agen tujuan, hasil pemeriksaan, serta versi yang ditinjau.'],
      ['PioCheck', 'Tinjau hasil', 'Periksa sumber, angka, tanggal, jadwal atau isi. Buka tautan gambar, video, dan audio yang diteruskan PioBot untuk pemeriksaan dan ACC media. Usulan perubahan diteruskan kepada Owner untuk ACC.'],
      ['Owner ITPIO', 'Putuskan jika ada perbedaan', 'PioBot menahan pekerjaan jika arahan bertentangan. Owner melihat kedua arahan dan PioBot menambahkan koreksi ke riwayat.'],
    ],
    gate: 'Kasus demo ini menunggu keputusan Owner atas koreksi delegasi.',
    approve: 'Keputusan Owner tercatat. PioBot meneruskan tugas dengan arahan yang dikoreksi.',
    revise: 'Tugas tetap tertahan. Arahan awal dan permintaan klarifikasi tetap terlihat di riwayat.',
  },
  {
    key: 'bot',
    name: 'PioBot',
    role: 'Asisten chat · pengawas tiga orchestrator',
    problem: 'Permintaan, jadwal, materi kelas, dan konten tercecer. Acara yang langsung dimasukkan berisiko bentrok.',
    prompt: 'Periksa hasil kerja divisi dan sampaikan hal yang perlu saya putuskan.',
    steps: [
      [
            "Pengguna → PioBot",
            "Terima permintaan",
            "Owner atau PioCheck menyampaikan kebutuhan lewat chat. PioBot melengkapi konteks dan memilih kepala divisi."
      ],
      [
            "PioBot → kepala divisi",
            "Delegasikan pekerjaan",
            "PioSales, PioLearn, atau PioStudio membagi tugas kepada subagen. Setiap subagen menunggu delegasi kepala divisinya."
      ],
      [
            "Kepala divisi → PioBot",
            "Periksa laporan",
            "Setelah kepala divisi melapor, PioBot memeriksa laporan terhadap permintaan pengguna. Untuk gambar, video, dan audio dari semua divisi, PioBot meneruskan tautan kepada PioCheck agar diperiksa langsung dan diberi ACC."
      ],
      [
            "PioBot → pengguna → kepala divisi",
            "Selesaikan kendala",
            "Jika ada ketidaksesuaian, celah, kebingungan, atau gangguan, PioBot wajib meminta solusi atau jawaban pengguna. Setiap usulan perubahan dilaporkan kepada PioCheck dan Owner ITPIO serta menunggu ACC Owner sebelum delegasi penerapannya dilanjutkan."
      ]
],
    gate: 'Pengguna memberikan jawaban atas kendala. Jika solusi membawa perubahan, penerapannya menunggu ACC Owner ITPIO.',
    approve: 'Jawaban pengguna dan ACC Owner atas perubahan tercatat dalam simulasi. PioBot melanjutkan delegasi kepada kepala divisi.',
    revise: 'PioBot meminta klarifikasi pengguna dan menahan delegasi lanjutan sampai jawabannya jelas.',
  },
  {
    key: 'growth',
    name: 'PioSales',
    role: 'Gadget, sparepart, dan aksesori',
    problem: 'Spesifikasi yang kurang lengkap menghasilkan pembanding harga keliru. Listing pasar belum menjamin stok atau harga jual.',
    prompt: 'Cari laptop 14 inci untuk kerja, RAM 16 GB, SSD 512 GB, unit bekas, maksimal Rp7 juta.',
    steps: [
      [
            "PioBot → PioSales → PGAsk",
            "Perinci kebutuhan",
            "PioSales dan PGAsk mendiskusikan merek, tipe, memori, storage, baterai, layar, kondisi, dan anggaran."
      ],
      [
            "PioSales → PioBot → pengguna",
            "Konfirmasi spesifikasi",
            "Kirim satu rangkuman pertanyaan per putaran. Jika jawaban belum lengkap, klarifikasi kembali sebelum riset."
      ],
      [
            "PioSales → PGRiset → PioSales",
            "Cari barang",
            "Setelah kebutuhan dipastikan, cari barang di Shopee, Tokopedia, dan Facebook Marketplace. Laporkan spesifikasi, harga, kondisi, tautan, dan tanggal cek."
      ],
      [
            "PioSales → PioBot → pengguna",
            "Tangani barang tidak tersedia",
            "Jika seluruh sumber tidak menyediakan barang sesuai kebutuhan, minta keputusan pengguna. Pengguna dapat memberi data barang dan harga langsung lewat chat."
      ],
      [
            "PioSales → PGQuo → PioSales",
            "Susun dan koreksi quotation",
            "Data barang dari riset atau pengguna menjadi dasar quotation. Gunakan template PioSales seperti invoice, dengan identitas customer, item, harga, S&K, dan garansi. PioSales memeriksa kesesuaian dan mengoreksi kesalahan pengetikan atau dokumen."
      ],
      [
            "PioSales → PioBot → pengguna",
            "Periksa hasil dan minta ACC",
            "PioBot mengecek quotation terhadap permintaan pengguna. Masalah wajib dikembalikan kepada pengguna untuk jawaban sebelum delegasi dilanjutkan. Quotation yang sesuai diajukan untuk ACC PioCheck."
      ]
],
    gate: 'Quotation yang diperiksa PioSales dan PioBot menunggu ACC PioCheck.',
    approve: 'Quotation disetujui dalam simulasi dan hasil keputusan disampaikan lewat PioBot.',
    revise: 'Draf kembali ke PioSales. Perubahan barang, jumlah, atau harga dilaporkan melalui PioBot kepada PioCheck dan Owner, lalu menunggu ACC Owner ITPIO.',
  },
  {
    key: 'learn',
    name: 'PioLearn',
    role: 'Materi kelas, pelatihan, dan workshop',
    problem: 'Bahan dari banyak format perlu dirangkum, dicek sumbernya, dan dibagikan hanya ke peserta yang berhak.',
    prompt: 'Buat materi workshop AI dasar untuk pemilik UMKM beserta latihan dan sumbernya.',
    steps: [
      [
            "PioBot → PioLearn → PLScan",
            "Asesmen kebutuhan",
            "PioLearn menugaskan PLScan memetakan tujuan, peserta, dan tingkat pemahaman. Klarifikasi diteruskan melalui PioBot kepada pengguna."
      ],
      [
            "PioLearn → PLBuild → PioLearn",
            "Riset dan susun materi",
            "Kurasi sumber, susun materi serta latihan di ClickUp, dan catat referensi. Sumber yang kurang dilaporkan kepada PioLearn lalu PioBot untuk keputusan pengguna."
      ],
      [
            "PioLearn → PLNote → PioLearn",
            "Lengkapi paket kelas",
            "Susun paket materi, latihan, referensi, usulan jadwal, biaya, serta informasi peserta. PioLearn memeriksa kesesuaian dengan asesmen dan menugaskan revisi."
      ],
      [
            "PioLearn → PioBot → pengguna",
            "Periksa laporan dan akses",
            "PioBot memeriksa paket terhadap permintaan awal. Kendala atau ketidaksesuaian dibawa kepada pengguna sebelum delegasi dilanjutkan. PioCheck memeriksa isi dan Owner mengesahkan versi final serta daftar akun Google penerima."
      ]
],
    gate: 'Publikasi menunggu ACC PioCheck dan Owner atas versi final. Perubahan isi atau penerima membutuhkan ACC Owner. Pemeriksaan gambar, video, dan audio melalui tautan cukup mendapat ACC PioCheck.',
    approve: 'Versi dan penerima disetujui dalam demo. PioBot menampilkan status siap terbit dan contoh hasil bagi Owner.',
    revise: 'PioLearn memperbaiki materi atau daftar penerima. Publikasi tetap menunggu ACC baru.',
  },
  {
    key: 'studio',
    name: 'PioStudio',
    role: 'Promosi dan kalender konten',
    problem: 'Ide konten, produksi, dan jadwal posting mudah terputus. Brief dan materi final perlu diperiksa sebelum tayang.',
    prompt: 'Buat rencana konten sebulan untuk promosi servis laptop. Campurkan carousel dan video, misalnya klip 10 detik.',
    steps: [
      [
            "PioBot → PioStudio → PSDraft",
            "Riset ide dan bahan",
            "PioStudio menerjemahkan permintaan pengguna menjadi tugas mencari ide dan mengumpulkan bahan sesuai niche. PSDraft mengembalikan brief untuk diperiksa PioStudio."
      ],
      [
            "PioStudio → PSMedia → PioStudio",
            "Produksi media",
            "PSMedia membuat carousel atau gambar, video, dan audio sesuai brief. PioStudio memeriksa hasil dan melaporkannya ke PioBot."
      ],
      [
            "PioStudio → PioBot → PioCheck",
            "Periksa hasil produksi",
            "PioStudio melaporkan hasil beserta tautan gambar, video, dan audio. PioBot meneruskan tautan kepada PioCheck untuk diperiksa langsung. ACC media cukup oleh PioCheck. Jika diperlukan perubahan, laporkan kepada PioCheck dan Owner, tunggu ACC Owner, lalu PioBot menugaskan PioStudio mengarahkan revisi ke PSDraft atau PSMedia."
      ],
      [
            "PioStudio → PSPost → PioStudio",
            "Riset Google setiap tanggal 28",
            "Setiap tanggal 28, PSPost mencari melalui Google informasi aturan algoritma dan waktu posting terbaru untuk Instagram, TikTok, serta YouTube Shorts. Catat tautan sumber, tanggal pemeriksaan, dan perubahan dibanding aturan serta jadwal yang sedang digunakan. Laporkan temuan kepada PioStudio sebelum mengusulkan jadwal percobaan."
      ],
      [
            "PSPost → PioStudio → PioBot → PioCheck dan Owner ITPIO",
            "Minta ACC Owner atas perubahan",
            "Temuan perubahan informasi penjadwalan atau aturan algoritma dilaporkan kepada PioCheck dan Owner ITPIO. Semua usulan perubahan menunggu ACC Owner sebelum diterapkan. PioStudio menjalankan posting setelah media di-ACC PioCheck dan seluruh perubahan yang terkait di-ACC Owner."
      ]
],
    gate: 'Demo menganggap tautan media sudah diperiksa dan di-ACC PioCheck. Usulan perubahan hasil riset tanggal 28 kini menunggu ACC Owner ITPIO.',
    approve: 'ACC Owner atas perubahan tercatat dalam simulasi. Dengan media yang sudah di-ACC PioCheck, PioBot meneruskan keputusan kepada PioStudio untuk memposting sesuai jadwal yang disetujui dan melaporkan status serta tautan tayang.',
    revise: 'Usulan perubahan tetap tertahan. PioBot menyampaikan catatan Owner kepada PioStudio, lalu usulan hasil revisi diajukan kembali untuk ACC Owner.',
  },
] as const

function WorkflowDemo() {
  const [showAnimation, setShowAnimation] = useState(false)
  const [selected, setSelected] = useState(0)
  const [step, setStep] = useState(0)
  const [decision, setDecision] = useState<'approve' | 'revise' | null>(null)
  const demo = workflows[selected]
  const lastStep = demo.steps.length - 1

  function selectScenario(index: number) {
    setSelected(index)
    setStep(0)
    setDecision(null)
  }

  return (
    <section className="bp-section" aria-labelledby="bpDemoTitle">
      <div className="bp-section-head">
        <div><h2 id="bpDemoTitle">Demo alur PioAssist</h2></div>
        <p>Pilih skenario, ikuti langkahnya, lalu coba ACC atau minta revisi. Semua data dan tindakan di bagian ini adalah simulasi.</p>
      </div>
      <details className="bp-video-demo" onToggle={event => setShowAnimation(event.currentTarget.open)}>
        <summary>Buka animasi 3D interaktif</summary>
        {showAnimation && (
          <iframe
            src="/assets/pioassist-interaktif.html"
            title="Animasi 3D interaktif PioAssist"
            sandbox="allow-scripts allow-downloads"
          />
        )}
      </details>
      <div className="bp-demo-lab">
        <div className="bp-demo-tabs" role="group" aria-label="Pilih skenario demo">
          {workflows.map((workflow, index) => (
            <button key={workflow.key} type="button" className={'bp-demo-tab' + (selected === index ? ' active' : '')} aria-pressed={selected === index} onClick={() => selectScenario(index)}>
              {workflow.name}
            </button>
          ))}
        </div>
        <div className={'bp-demo-view ' + demo.key}>
          <div className="bp-demo-prompt"><small>Contoh chat · {demo.name}</small><p>“{demo.prompt}”</p></div>
          <p className="bp-demo-route" role="status">Langkah {step + 1} dari {demo.steps.length} · {demo.steps[step][1]}</p>
          <ol className="bp-demo-sequence" key={demo.key}>
            {demo.steps.map(([actor, label, detail], index) => (
              <li key={label} aria-current={index === step ? 'step' : undefined} className={index === step ? 'bp-demo-step-current' : undefined}>
                <small>{actor}</small><strong>{label}</strong><p>{detail}</p>
              </li>
            ))}
          </ol>
          <div className="bp-demo-owner-gate">
            <div><small>Keputusan simulasi</small><p>{demo.gate}</p></div>
            <div className="bp-demo-actions">
              <button type="button" disabled={step === 0} onClick={() => { setStep(step - 1); setDecision(null) }}>Kembali</button>
              {step < lastStep ? (
                <button type="button" className="approve" onClick={() => setStep(step + 1)}>Langkah berikutnya</button>
              ) : (
                <>
                  <button type="button" className="approve" onClick={() => setDecision('approve')}>{demo.key === 'studio' ? 'ACC Owner' : 'ACC'}</button>
                  <button type="button" className="revise" onClick={() => setDecision('revise')}>Minta revisi</button>
                </>
              )}
            </div>
          </div>
          <div role="status" aria-atomic="true">
            {decision && <p className={'bp-demo-decision ' + decision}>{decision === 'approve' ? demo.approve : demo.revise}</p>}
          </div>
        </div>
      </div>
    </section>
  )
}

const subagents = {
  PioSales: [
    ['PGAsk', 'Diskusikan rincian spesifikasi dengan PioSales dan siapkan pertanyaan untuk pengguna.'],
    ['PGRiset', 'Cari barang sesuai kebutuhan terkonfirmasi di Shopee, Tokopedia, dan Facebook Marketplace. Laporkan hasil kepada PioSales.'],
    ['PGQuo', 'Buat quotation dengan template PioSales, identitas customer, item, harga, S&K, serta garansi. Kembalikan ke PioSales.'],
  ],
  PioLearn: [
    ['PLScan', 'Petakan tujuan dan tingkat pemahaman peserta.'],
    ['PLBuild', 'Kurasi sumber dan susun materi serta latihan di ClickUp.'],
    ['PLNote', 'Lengkapi paket kelas dengan materi, latihan, referensi, jadwal, biaya, dan informasi peserta.'],
  ],
  PioStudio: [
    ['PSDraft', 'Riset ide dan kumpulkan bahan sesuai niche serta brief yang didelegasikan PioStudio.'],
    ['PSMedia', 'Buat gambar atau carousel, video, dan audio sesuai brief. Laporkan hasil kepada PioStudio.'],
    ['PSPost', 'Riset melalui Google setiap tanggal 28 untuk aturan algoritma dan waktu posting tiap kanal. Laporkan perubahan kepada PioStudio untuk diteruskan melalui PioBot kepada PioCheck dan Owner. Penerapan perubahan menunggu ACC Owner.'],
  ],
} as const

function SubagentList({ team }: { team: keyof typeof subagents }) {
  return (
    <ul className="bp-subagents" aria-label={`Subagen ${team}`}>
      {subagents[team].map(([name, detail]) => (
        <li key={name}><b>{name}</b><p>{detail}</p></li>
      ))}
    </ul>
  )
}

function WorkflowDiagram() {
  const [selected, setSelected] = useState('growth')
  const division = workflows.find(workflow => workflow.key === selected)!

  return (
    <section className="bp-section" aria-labelledby="bpDiagramTitle">
      <div className="bp-section-head">
        <div><h2 id="bpDiagramTitle">Diagram delegasi dan pemeriksaan</h2></div>
        <p>Pilih kepala divisi untuk mengikuti alur tugas, laporan, dan keputusan pengguna.</p>
      </div>
      <div className="bp-demo-tabs" role="group" aria-label="Pilih diagram divisi">
        {workflows.filter(workflow => ['growth', 'learn', 'studio'].includes(workflow.key)).map(workflow => (
          <button type="button" className={'bp-demo-tab' + (selected === workflow.key ? ' active' : '')} aria-pressed={selected === workflow.key} key={workflow.key} onClick={() => setSelected(workflow.key)}>{workflow.name}</button>
        ))}
      </div>
      <figure className="bp-workflow-diagram" aria-label={'Diagram workflow ' + division.name}>
        <figcaption><strong>{division.name}</strong> · kepala divisi mengendalikan delegasi dan memeriksa hasil subagen</figcaption>
        <div className="bp-flow-node"><strong>Pengguna → PioBot → {division.name}</strong><p>Permintaan masuk melalui chat Owner atau PioCheck.</p></div>
        <ol className="bp-diagram-path">
          {division.steps.map(([actor, label, detail]) => (
            <li key={label}>
              <span className="bp-flow-arrow" aria-hidden="true">↓</span>
              <div className="bp-flow-node"><small>{actor}</small><h3>{label}</h3><p>{detail}</p></div>
              {selected === 'growth' && label === 'Tangani barang tidak tersedia' && (
                <aside className="bp-flow-return"><strong>↳ Barang tersedia</strong><p>Lanjut ke PGQuo dengan hasil riset. Jika pengguna memberi data barang sendiri, PioBot meneruskannya ke PioSales untuk langsung menugaskan PGQuo.</p></aside>
              )}
            </li>
          ))}
        </ol>
        <div className="bp-flow-branches" aria-label="Wewenang persetujuan">
          <div className="bp-flow-node"><strong>Pemeriksaan media → ACC PioCheck</strong><p>Kepala divisi melapor → PioBot meneruskan tautan gambar, video, atau audio → PioCheck memeriksa langsung dan memberi ACC media.</p></div>
          <div className="bp-flow-return"><strong>Usulan perubahan → ACC Owner ITPIO</strong><p>Kepala divisi → PioBot → PioCheck dan Owner. Setiap usulan perubahan menunggu ACC Owner sebelum diterapkan.</p></div>
        </div>
        <div className="bp-flow-decision">
          <strong>Hasil sesuai permintaan dan persetujuan lengkap?</strong>
          <div className="bp-flow-branches">
            <div className="bp-flow-return"><strong>Belum → kembali ke pengguna</strong><p>PioBot menyampaikan celah, ketidaksesuaian, atau kendala. Pengguna memberi jawaban. Jika ada usulan perubahan, tunggu ACC Owner → PioBot → {division.name} → subagen yang ditugaskan. Hasil diperiksa dan dilaporkan kembali.</p></div>
            <div className="bp-flow-node"><strong>Ya → {selected === 'studio' ? 'PioStudio memposting' : selected === 'learn' ? 'PioLearn menerbitkan' : 'Quotation disampaikan lewat PioBot'}</strong><p>{selected === 'studio' ? 'Setelah media di-ACC PioCheck dan seluruh perubahan terkait di-ACC Owner, PioBot meneruskan persetujuan. PioStudio memposting sesuai jadwal yang disetujui lalu melaporkan status serta tautan melalui PioBot.' : selected === 'learn' ? 'Setelah ACC PioCheck dan Owner, PioLearn menerbitkan paket di web member sesuai daftar penerima yang disetujui. Tautan hasil kembali melalui PioBot.' : 'PioBot menyampaikan quotation yang telah diperiksa beserta keputusan ACC PioCheck kepada pengguna. Setiap perubahan terkait telah mendapat ACC Owner.'}</p></div>
          </div>
        </div>
        {selected === 'studio' && <p className="bp-delegation-note">Setiap tanggal 28, PSPost meriset melalui Google dan mencatat tautan sumber serta tanggal pemeriksaan. Perubahan aturan algoritma dan penjadwalan dilaporkan melalui PioStudio → PioBot → PioCheck dan Owner ITPIO. Jadwal percobaan yang disetujui Owner dievaluasi melalui performa akun.</p>}
      </figure>
    </section>
  )
}

function BlueprintPage() {
  return (
    <div className="bp-page">
      <header className="bp-hero">
        <div className="bp-hero-copy">
          <p className="bp-kicker">Blueprint operasional ITPIO</p>
          <h1 id="blueprintTitle">PioAssist</h1>
          <p>Owner ITPIO dan PioCheck bekerja lewat chat PioBot. PioBot mengawasi PioSales, PioLearn, dan PioStudio, lalu mengembalikan hasil, laporan, serta permintaan persetujuan ke workspace.</p>
        </div>
        <div className="bp-signature">
          <span><strong>Owner ITPIO</strong><small>Keputusan akhir dan pembelian</small></span>
          <span><strong>PioCheck</strong><small>Admin manusia yang memberi arahan dan memeriksa hasil</small></span>
          <span><strong>PioBot</strong><small>Asisten chat dan pengawas tiga orchestrator</small></span>
        </div>
      </header>

      <section className="bp-section" aria-labelledby="bpProblemsTitle">
        <div className="bp-section-head"><div><h2 id="bpProblemsTitle">Masalah yang ditangani</h2></div></div>
        <div className="bp-role-grid">
          {workflows.map(workflow => (
            <article key={workflow.key} className="bp-problem-card">
              <h3>{workflow.name}</h3><p>{workflow.problem}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="bp-section" aria-labelledby="bpMapTitle">
        <div className="bp-section-head"><div><h2 id="bpMapTitle">Cara kerja WebApp PioAssist</h2></div><p>Satu ruang kerja untuk chat, usulan jadwal, hasil kerja, dan keputusan.</p></div>
        <div className="bp-routing">
          <div className="bp-team-leads">
            <article className="bp-route-hub"><strong>Owner ITPIO</strong><p>Memberi arahan, memberi ACC atas setiap usulan perubahan sebelum diterapkan, memegang keputusan akhir, dan menangani pembelian.</p></article>
            <article className="bp-route-hub"><strong>PioCheck · Admin ITPIO</strong><p>Mendelegasikan tugas dan memeriksa hasil. Memeriksa gambar, video, dan audio langsung melalui tautan dari PioBot serta memberi ACC media. Usulan perubahan menunggu ACC Owner.</p></article>
          </div>
          <div className="bp-branch-line" aria-hidden="true" />
          <article className="bp-route-hub"><small>Chat PioAssist · di bawah pengawasan PioCheck</small><strong>PioBot</strong><p>Menerima arahan kedua pengguna, menjawab permintaan laporan, menangani kalender, dan mendelegasikan pekerjaan spesialis. PioBot memeriksa hasil sebelum mengirimkannya untuk ditinjau manusia.</p></article>
          <div className="bp-branch-line" aria-hidden="true" />
          <p className="bp-delegation-note">Setiap kepala divisi menugaskan tiga subagen yang menunggu delegasi. Semua hasil subagen kembali ke kepala divisi dan dilaporkan ke PioBot untuk diteruskan kepada pengguna.</p>
          <div className="bp-route-grid">
            <article className="bp-route-card market">
              <strong>PioSales</strong><p>Spesifikasi, riset harga, dan dokumen penjualan</p>
              <SubagentList team={'PioSales'} />
            </article>
            <article className="bp-route-card learn">
              <strong>PioLearn</strong><p>Riset sumber dan materi kelas</p>
              <SubagentList team={'PioLearn'} />
            </article>
            <article className="bp-route-card studio">
              <strong>PioStudio</strong><p>Brief promosi, produksi, dan kalender posting</p>
              <SubagentList team={'PioStudio'} />
            </article>
          </div>
        </div>
        <div className="bp-checkrail">
          <article className="bp-check-card"><strong>Masuk lewat chat</strong><p>Owner masuk dengan Google. PioCheck memakai akses admin dan bekerja sesuai izin. PioBot dapat meminta konteks tambahan sebelum menindaklanjuti.</p></article>
          <article className="bp-check-card"><strong>Periksa sebelum bertindak</strong><p>PioBot mengecek bentrok, buffer 20%, dan batas dua jam untuk blok layanan siang, lalu meminta konfirmasi. Untuk tugas agen, hasil, revisi, dan ACC kembali ke chat.</p></article>
          <article className="bp-check-card"><strong>Lihat status dan hasil</strong><p>Chat atau notifikasi menampilkan status pekerjaan, langkah berikutnya, dan tautan hasil sesuai akses. Contoh di Blueprint memakai data simulasi.</p></article>
        </div>
        <div className="bp-checkrail" aria-label="Laporan dan riwayat tugas">
          <article className="bp-check-card"><strong>Laporan operasional</strong><p>PioBot melapor ke PioCheck dan Owner tentang hasil dari ketiga orchestrator, tugas selesai atau tertahan, dan persetujuan yang masih dibutuhkan. PioBot juga menyiapkan ringkasan harian.</p></article>
          <article className="bp-check-card"><strong>Laporan keputusan dan delegasi</strong><p>PioBot melaporkan ke keduanya apa yang diputuskan atau ditugaskan PioCheck, tindak lanjut PioBot, dan apa yang perlu diperiksa Owner.</p></article>
          <article className="bp-check-card"><strong>Riwayat per tugas</strong><p>Catat siapa yang memberi instruksi, isi arahan, waktu, agen tujuan, hasil pengecekan, versi yang di-ACC, dan tindakan akhir. Koreksi masuk sebagai catatan baru sehingga keputusan sebelumnya tetap dapat ditelusuri.</p></article>
        </div>
      </section>

      <WorkflowDiagram />

      <section className="bp-section" aria-labelledby="bpFlowsTitle">
        <div className="bp-section-head"><div><h2 id="bpFlowsTitle">Workflow tiap peran</h2></div></div>
        <div className="bp-orchestrators">
          {workflows.map(workflow => (
            <article key={workflow.key} className={'bp-orchestrator-card ' + (workflow.key === 'learn' ? 'teach' : workflow.key === 'studio' ? 'content' : '')}>
              <div className="bp-orchestrator-head"><div><h3>{workflow.name}</h3><p>{workflow.role}</p></div></div>
              {workflow.name !== 'PioCheck' && workflow.name !== 'PioBot' && (
                <SubagentList team={workflow.name} />
              )}
              <ol className="bp-agent-flow">
                {workflow.steps.map(([actor, label, detail]) => (
                  <li className="bp-stage" key={label}><small>{actor}</small><h4>{label}</h4><p>{detail}</p></li>
                ))}
              </ol>
            </article>
          ))}
        </div>
      </section>

      <WorkflowDemo />

      <footer className="bp-footer" aria-label="Status fitur">
        <div className="bp-live-statuses">
          <div className="bp-live-status"><span className="bp-status">Modul web yang tersedia</span><p>Chat, Kalender, ClickUp dan Drive, Riset Harga, dan PioSales. Integrasi membutuhkan konfigurasi masing-masing.</p></div>
          <div className="bp-live-status planned"><span className="bp-status planned">Alur yang direncanakan</span><p>Wewenang PioCheck sesuai desain baru, audit dan laporan harian, orkestrasi penuh, publikasi web member dengan akses terbatas, produksi Luma, dan penjadwalan konten.</p></div>
        </div>
      </footer>
    </div>
  )
}

export default BlueprintPage

const mountNode = document.getElementById('blueprint-root')
if (mountNode) createRoot(mountNode).render(<BlueprintPage />)
