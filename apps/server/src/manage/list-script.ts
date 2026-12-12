import type { Pages } from '../ui/pages.js'
import { servedScript } from '../ui/script.js'

/**
 * The script of the list of users, the only one in the administration. It spares clicks and does nothing the page
 * cannot do without it: the list is filtered, sorted and paged by the server, from the address of the page.
 *
 * - A choice in a list of the filters or of the paging bar sends its form at once, and so does the exact value of a
 *   claim after a short pause in typing, and a search that was emptied. Without the script the Enter key and the
 *   buttons send the same forms.
 * - The condition of the claim filter can only be chosen once a claim is chosen, the exact value only for "Equals".
 * - The cursor is back in the field it was in when the page comes back with the new result.
 * - Coming back from a user, the list stands where it stood. Without the script the browser goes to the row of
 *   that user, which the address names.
 *
 * It makes no requests of its own: it sends the forms of the page, as a click would. What it remembers from one
 * page to the next (the field the cursor was in, or the user that was opened and where the list stood) is kept in
 * the tab, read once and deleted. Written for browsers as they are, like the script for passkeys: no dependency, no
 * module, nothing to compile.
 */
const SOURCE = String.raw`(function () {
  'use strict'

  var filters = document.querySelector('form[data-list="filters"]')
  if (!filters) return

  var KEY = 'pforte.manage.list'
  var remembered = {}
  try {
    remembered = JSON.parse(window.sessionStorage.getItem(KEY) || '{}') || {}
    window.sessionStorage.removeItem(KEY)
  } catch (error) {}
  var remember = function (what) {
    try { window.sessionStorage.setItem(KEY, JSON.stringify(what)) } catch (error) {}
  }

  var each = function (selector, action) { Array.prototype.forEach.call(document.querySelectorAll(selector), action) }
  var search = filters.elements.search
  var claim = filters.elements.claimType
  var condition = filters.elements.claimMode
  var value = filters.elements.claimValue
  var applied = { search: search.value, value: value ? value.value : '' }
  var pause

  // What is empty need not be in the address of the list.
  var withoutEmpty = function (form) {
    Array.prototype.forEach.call(form.elements, function (control) {
      if (control.name && control.value === '') control.disabled = true
    })
  }
  var send = function (form, focus) {
    clearTimeout(pause)
    if (focus) remember({ focus: focus })
    withoutEmpty(form)
    form.submit()
  }
  filters.addEventListener('submit', function () {
    clearTimeout(pause)
    var active = document.activeElement
    if (active && active.form === filters && active.name) remember({ focus: active.name })
    withoutEmpty(filters)
  })

  var dependOnClaim = function () {
    if (!claim) return
    condition.disabled = !claim.value
    value.disabled = !claim.value || condition.value !== 'equals'
  }
  dependOnClaim()

  search.addEventListener('input', function () {
    if (search.value === '' && applied.search !== '') send(filters, 'search')
  })
  filters.elements.status.addEventListener('change', function () { send(filters, 'status') })
  if (claim) {
    claim.addEventListener('change', function () {
      condition.value = 'set'
      value.value = ''
      dependOnClaim()
      send(filters, 'claimType')
    })
    condition.addEventListener('change', function () {
      value.value = ''
      dependOnClaim()
      send(filters, condition.value === 'equals' ? 'claimValue' : 'claimMode')
    })
    value.addEventListener('input', function () {
      clearTimeout(pause)
      pause = setTimeout(function () {
        if (value.value.trim() !== applied.value) send(filters, document.activeElement === value ? 'claimValue' : '')
      }, 350)
    })
  }

  // The paging bar: a choice is enough, the buttons that send it are for a page without script.
  each('form[data-list="pages"]', function (form) {
    form.addEventListener('change', function () { send(form) })
  })
  each('form[data-list="pages"] button', function (button) { button.hidden = true })

  if (remembered.focus && filters.elements[remembered.focus] && !filters.elements[remembered.focus].disabled) {
    var control = filters.elements[remembered.focus]
    control.focus()
    if (control.tagName === 'INPUT') {
      try { control.setSelectionRange(control.value.length, control.value.length) } catch (error) {}
    }
  }

  // Leaving for a user: where the list stands. Coming back from that user: there again.
  var table = document.querySelector('.results .scroll')
  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('a[data-user]') : null
    if (link) remember({ user: link.getAttribute('data-user'), top: window.scrollY, left: table ? table.scrollLeft : 0 })
  })
  if (remembered.user && window.location.hash === '#user-' + remembered.user) {
    var restore = function () {
      if (table) table.scrollLeft = remembered.left || 0
      window.scrollTo(0, remembered.top || 0)
    }
    // The browser goes to the row the address names once the page is drawn; after that the list is put where it stood.
    window.addEventListener('load', function () {
      window.requestAnimationFrame(function () { window.requestAnimationFrame(restore) })
    })
  }
})()
`

/** Serves the script of the list and names it to the page that runs it (see `servedScript`). */
export const createListScript = ({ issuer, ui }: { issuer: string; ui: { pages: Pick<Pages, 'contentSecurityPolicy'> } }) => servedScript({ name: 'manage-list', source: SOURCE, issuer, ui })
