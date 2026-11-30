'use client'

// =============================================================================
//  /templates — container templates, ISO images, VM templates, cloud images
//
//  What Proxmox offers for installing things, made simple: browse and download
//  templates, keep ISOs, turn a VM into a template, build a cloud-init template
//  from an official image, and create guests from any of them. The Create wizard
//  shows its plan first and runs as a tracked job; every change is confirmed.
// =============================================================================

import { useState } from 'react'
import { atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Page, HudHeader, styles } from '@/components/visual/kit'
import { ContainerTab } from '@/components/templates/ContainerTab'
import { IsoTab } from '@/components/templates/IsoTab'
import { VmTab } from '@/components/templates/VmTab'
import { CloudTab } from '@/components/templates/CloudTab'
import { CreateWizard } from '@/components/templates/CreateWizard'

type Tab = 'ct' | 'iso' | 'vm' | 'cloud'
const TABS: Array<{ id: Tab; label: string }> = [{ id: 'ct', label: 'Containers' }, { id: 'iso', label: 'ISO images' }, { id: 'vm', label: 'VM templates' }, { id: 'cloud', label: 'Cloud images' }]

export default function TemplatesPage() {
  const { role } = useSession()
  const canWrite = atLeast(role, 'admin')
  const [tab, setTab] = useState<Tab>('ct')
  const [wiz, setWiz] = useState<{ kind: 'ct' | 'vm'; source: string; name: string } | null>(null)
  const [stamp, setStamp] = useState(0)

  return (
    <Page>
      <HudHeader eyebrow="Install from" title="Templates" icon="plugin" label="Templates">
        <p style={{ margin: 0, color: 'var(--text-soft)', fontSize: 14 }}>Download a template or image, then create a container or VM from it. HyperProx checks the plan first and keeps any login it makes in the vault.</p>
      </HudHeader>
      <div className={styles.row} role="tablist" aria-label="Template kinds">
        {TABS.map(t => <button key={t.id} role="tab" aria-selected={tab === t.id} type="button" className={`${styles.btn} ${tab === t.id ? styles.btnPri : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      <div key={stamp}>
        {tab === 'ct' && <ContainerTab canWrite={canWrite} onCreate={volid => setWiz({ kind: 'ct', source: volid, name: volid.split('/').pop() ?? volid })} />}
        {tab === 'iso' && <IsoTab canWrite={canWrite} />}
        {tab === 'vm' && <VmTab canWrite={canWrite} onClone={t => setWiz({ kind: 'vm', source: String(t.vmid), name: t.name || `template ${t.vmid}` })} />}
        {tab === 'cloud' && <CloudTab canWrite={canWrite} onDeploy={() => setTab('vm')} />}
      </div>
      {wiz && <CreateWizard kind={wiz.kind} source={wiz.source} sourceName={wiz.name} onClose={() => { setWiz(null); setStamp(x => x + 1) }} />}
    </Page>
  )
}
