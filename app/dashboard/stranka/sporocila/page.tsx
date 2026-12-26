'use client'

import { useState, useRef } from 'react'
import { createClient } from '@/lib/supabase/client'
import { ConversationList, useConversations } from '@/components/messages/ConversationList'
import { ChatPanel } from '@/components/messages/ChatPanel'
import { useMessagingUser, useRealtimeSporocila } from '@/hooks/useRealtimeSporocila'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'

export default function StankaSporocila() {
  const currentUser = useMessagingUser('/prijava')

  if (!currentUser) {
    return (
      <div className="flex items-center justify-center p-8">
        <p className="text-slate-500">Nalaganje...</p>
      </div>
    )
  }

  return <Inbox key={currentUser.id} currentUser={currentUser} />
}

function Inbox({ currentUser }: { currentUser: { id: string } }) {
  const list = useConversations(currentUser.id)
  const selection = useRef(0)
  const [selectedPovprasevanje, setSelectedPovprasevanje] = useState<string | null>(null)
  const [selectedReceiver, setSelectedReceiver] = useState<string | null>(null)
  const [receiverName, setReceiverName] = useState<string | null>(null)
  const [povprasevanjeInfo, setPovprasevanjeInfo] = useState<any>(null)
  const [showMobileChat, setShowMobileChat] = useState(false)
  const supabase = createClient()

  const { sporocila, sendMessage, isLoading, error } = useRealtimeSporocila(
    selectedPovprasevanje || '',
    currentUser.id,
    selectedReceiver || ''
  )

  const handleSelectConversation = async (povprasevanjeId: string, receiverId: string) => {
    const request = ++selection.current
    setReceiverName(null)
    setPovprasevanjeInfo(null)
    setSelectedPovprasevanje(povprasevanjeId)
    setSelectedReceiver(receiverId)
    setShowMobileChat(true)

    const [povData, profData] = await Promise.all([
      supabase.from('povprasevanja').select('title').eq('id', povprasevanjeId).single(),
      supabase.from('profiles').select('full_name').eq('id', receiverId).single(),
    ])
    if (selection.current !== request) return

    if (povData.data) {
      setPovprasevanjeInfo(povData.data)
    }

    const prof = profData.data as { full_name?: string | null } | null
    setReceiverName(prof?.full_name ?? receiverId)
  }

  return (
    <div className="space-y-6">
      {error && <p role="alert">{error}</p>}
      <div>
        <h1 className="text-3xl font-bold text-slate-900">Sporočila</h1>
        <p className="text-slate-600 mt-1">Komunicirajte z mojstri</p>
      </div>

      {/* Mobile: Show chat if selected, list otherwise */}
      <div className="md:hidden">
        {showMobileChat && selectedPovprasevanje && selectedReceiver ? (
          <div className="space-y-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setShowMobileChat(false); setSelectedReceiver(null) }}
              className="flex items-center gap-2"
            >
              <ArrowLeft className="w-4 h-4" />
              Nazaj na pogovore
            </Button>
            <ChatPanel key={`${selectedPovprasevanje}:${selectedReceiver}`}
              messages={sporocila}
              currentUserId={currentUser.id}
              otherUserName={receiverName || selectedReceiver}
              receiverId={selectedReceiver}
              onSendMessage={sendMessage}
              isLoading={isLoading}
              povprasevanjeTitle={povprasevanjeInfo?.title}
            />
          </div>
        ) : (
          <ConversationList
            list={list}
            selectedReceiver={selectedReceiver}
            selectedConversation={selectedPovprasevanje}
            onSelectConversation={handleSelectConversation}
          />
        )}
      </div>

      {/* Desktop: 2-panel layout */}
      <div className="hidden md:flex gap-4 h-[calc(100vh-200px)]">
        <div className="w-1/3">
          <ConversationList
            list={list}
            selectedReceiver={selectedReceiver}
            selectedConversation={selectedPovprasevanje}
            onSelectConversation={handleSelectConversation}
          />
        </div>

        <div className="w-2/3">
          {selectedPovprasevanje && selectedReceiver ? (
            <ChatPanel key={`${selectedPovprasevanje}:${selectedReceiver}`}
              messages={sporocila}
              currentUserId={currentUser.id}
              otherUserName={receiverName || selectedReceiver}
              receiverId={selectedReceiver}
              onSendMessage={sendMessage}
              isLoading={isLoading}
              povprasevanjeTitle={povprasevanjeInfo?.title}
            />
          ) : (
            <div className="bg-white rounded-lg border flex items-center justify-center h-full">
              <p className="text-slate-500">Izberite pogovor za prikaz sporočil</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
