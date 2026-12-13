import { useState, useEffect } from 'react'
import { PluginInfo, AuthMethod } from '../../shared/types'

interface PluginSettingsTabProps {
  plugin: PluginInfo
}

export default function PluginSettingsTab({ plugin }: PluginSettingsTabProps) {
  const [authenticated, setAuthenticated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [activeMethodId, setActiveMethodId] = useState<string>('')
  const [feedToPet, setFeedToPet] = useState(false)
  const [customIcon, setCustomIcon] = useState('')
  const [hotkey, setHotkey] = useState('')

  const authMethods = plugin.authMethods || []

  useEffect(() => {
    // Set default active method
    if (authMethods.length > 0 && !activeMethodId) {
      setActiveMethodId(authMethods[0].id)
    }
  }, [authMethods, activeMethodId])

  useEffect(() => {
    setLoading(true)
    setMessage(null)
    window.electronAPI.plugin.isAuthenticated(plugin.id).then((result) => {
      setAuthenticated(result)
      setLoading(false)
    })
    // Load feedToPet preference
    window.electronAPI.db.getState(`plugin:${plugin.id}:feedToPet`).then((val) => {
      setFeedToPet(val === 'true')
    })
    // Load custom icon
    window.electronAPI.db.getState(`plugin:${plugin.id}:customIcon`).then((val) => {
      if (val) setCustomIcon(val)
    })
    // Load hotkey
    window.electronAPI.db.getState(`plugin:${plugin.id}:hotkey`).then((val) => {
      if (val) setHotkey(val)
    })
  }, [plugin.id])

  const activeMethod: AuthMethod | undefined = authMethods.find((m) => m.id === activeMethodId)
  const activeFields = activeMethod?.fields || []

  const handleFieldChange = (key: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [key]: value }))
  }

  const handleTabChange = (methodId: string) => {
    setActiveMethodId(methodId)
    setFieldValues({})
    setMessage(null)
  }

  const handleSubmit = async () => {
    // Validate required fields for active method
    const missingFields = activeFields
      .filter((f) => f.required !== false && !fieldValues[f.key]?.trim())
    if (missingFields.length > 0) {
      setMessage({ ok: false, text: `请填写：${missingFields.map((f) => f.label).join('、')}` })
      return
    }

    setSubmitting(true)
    setMessage(null)
    try {
      const credentials = { ...fieldValues, _authMethod: activeMethodId }
      const result = await window.electronAPI.plugin.login(plugin.id, credentials)
      if (result.ok) {
        setAuthenticated(true)
        setMessage({ ok: true, text: result.message })
      } else {
        setMessage({ ok: false, text: result.message })
      }
    } catch (err: any) {
      setMessage({ ok: false, text: err.message || '操作失败' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleLogout = async () => {
    setSubmitting(true)
    setMessage(null)
    try {
      await window.electronAPI.plugin.logout(plugin.id)
      setAuthenticated(false)
      setFieldValues({})
      setMessage({ ok: true, text: '已登出' })
    } catch (err: any) {
      setMessage({ ok: false, text: err.message || '登出失败' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleHotkeySave = async () => {
    setMessage(null)
    try {
      await window.electronAPI.db.setState(`plugin:${plugin.id}:hotkey`, hotkey.trim())
      setHotkey(hotkey.trim())
      setMessage({ ok: true, text: hotkey.trim() ? '快捷键已生效' : '快捷键已清除' })
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : '快捷键设置失败' })
    }
  }

  const getButtonText = () => {
    if (!activeMethod) return '登录'
    switch (activeMethod.id) {
      case 'credentials': return '登录'
      case 'apikey': return '保存'
      case 'token': return '保存'
      default: return '登录'
    }
  }

  if (loading) {
    return <div className="settings-pane"><p>加载中...</p></div>
  }

  return (
    <div className="settings-pane">
      <div className="settings-pane-heading">
        <h2>{plugin.name}</h2>
        <p>{plugin.description}</p>
      </div>
      <div className="settings-card">
      <div className="settings-field plugin-icon-field">
        <label>图标</label>
        <input
          type="text"
          value={customIcon}
          onChange={(e) => {
            const val = e.target.value
            setCustomIcon(val)
            window.electronAPI.db.setState(`plugin:${plugin.id}:customIcon`, val).catch(() => { /* The persistent storage notice reports disk failures. */ })
          }}
          placeholder={plugin.icon || '🔌'}
          maxLength={2}
          style={{ width: 60 }}
        />
      </div>
      <div className="settings-field plugin-hotkey-field">
        <label>快捷键</label>
        <input
          type="text"
          value={hotkey}
          onChange={(e) => setHotkey(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void handleHotkeySave() }}
          placeholder="例如 Alt+B"
        />
        <button type="button" className="app-button settings-secondary-btn" onClick={() => { void handleHotkeySave() }}>应用</button>
        <span className="settings-help">留空并应用可清除快捷键</span>
      </div>
      </div>
      <div className="settings-section-title">账户连接</div>
      <div className="settings-card">
      {authenticated ? (
        <>
          <div className="settings-field settings-field-row">
            <label>状态</label>
            <span className="plugin-auth-status">已登录</span>
          </div>
          {activeFields
            .filter((f) => f.persistent)
            .map((field) => (
              <div key={field.key} className="settings-field">
                <label>{field.label}</label>
                <input
                  type="text"
                  value={fieldValues[field.key] || ''}
                  disabled
                  placeholder={field.placeholder}
                />
              </div>
            ))}
          <div className="settings-field">
            <button
              type="button"
              className="app-button plugin-auth-btn plugin-logout-btn"
              onClick={handleLogout}
              disabled={submitting}
            >
              登出
            </button>
          </div>
        </>
      ) : (
        <>
          {authMethods.length > 1 && (
            <div className="plugin-auth-tabs">
              {authMethods.map((method) => (
                <button
                  key={method.id}
                  className={`plugin-auth-tab${activeMethodId === method.id ? ' plugin-auth-tab-active' : ''}`}
                  onClick={() => handleTabChange(method.id)}
                  disabled={submitting}
                >
                  {method.label}
                </button>
              ))}
            </div>
          )}
          {activeFields.map((field) => (
            <div key={field.key} className="settings-field">
              <label>{field.label}</label>
              <input
                type={field.type === 'url' ? 'text' : field.type}
                value={fieldValues[field.key] || ''}
                onChange={(e) => handleFieldChange(field.key, e.target.value)}
                placeholder={field.placeholder}
                disabled={submitting}
              />
            </div>
          ))}
          <div className="settings-field">
            <button
              type="button"
              className="app-button app-button-primary plugin-auth-btn"
              onClick={handleSubmit}
              disabled={submitting}
            >
              {submitting ? '处理中...' : getButtonText()}
            </button>
          </div>
        </>
      )}
      {message && (
        <div className={`plugin-message ${message.ok ? 'plugin-message-ok' : 'plugin-message-error'}`}>
          {message.text}
        </div>
      )}
      </div>

      <div className="settings-card settings-field-row plugin-comment-card">
        <label>执行后宠物评论</label>
        <label className="settings-switch">
          <input
            type="checkbox"
            aria-label="执行后宠物评论"
            checked={feedToPet}
            onChange={(e) => {
              setFeedToPet(e.target.checked)
              window.electronAPI.db.setState(`plugin:${plugin.id}:feedToPet`, e.target.checked ? 'true' : 'false').catch(() => { /* The persistent storage notice reports disk failures. */ })
            }}
          />
          <span className="settings-switch-slider" />
        </label>
      </div>
    </div>
  )
}
