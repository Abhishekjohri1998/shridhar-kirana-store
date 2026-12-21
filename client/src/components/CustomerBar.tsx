import { useEffect, useRef, useState } from 'react';
import {
  checkCustomer,
  customerName,
  customerPhones,
  customerTotal,
  money,
  searchKey,
  type Customer,
} from '@shridhar/shared';
import { billingName, customerFocusPlan, type CustomerField } from '@shridhar/shared';
import { CustomersIcon } from './Icons';
import { api } from '../lib/api';
import { useShop } from '../lib/useShop';

/**
 * Customer name and phone for the top of the slip.
 *
 * Typing either one searches the customers already on file and offers them, which is what the
 * shop asked for -- a regular should not have to be re-entered, and re-entering them by hand is
 * how you end up with the same person stored three times.
 */
/** The three boxes, so the bill screen's F2 / Shift+F2 / F3 can put the cursor in them. */
export type CustomerFields = { name: HTMLInputElement | null; nameKn: HTMLInputElement | null; phone: HTMLInputElement | null };
/** Set by the bar: puts the cursor in one of its boxes, opening the section first if needed. */
export type CustomerFocus = { current: ((field: CustomerField) => void) | null };

export function CustomerBar({ focusRef }: { focusRef?: CustomerFocus } = {}) {
  const fieldRefs = useRef<CustomerFields>({ name: null, nameKn: null, phone: null });
  /** A box asked for before it was mounted; focused by the effect below once it is. */
  const [pendingFocus, setPendingFocus] = useState<CustomerField | null>(null);
  const shop = useShop();
  const t = shop.t;
  // Held in the shared draft, not here: the bill needs to read it at print time, and switching
  // tabs used to throw it away.
  const name = shop.customerDraft.name;
  const nameKn = shop.customerDraft.nameKn;
  const phone = shop.customerDraft.phone;
  const setName = (next: string) => shop.setCustomerDraft({ name: next, nameKn, phone });
  const setNameKn = (next: string) => shop.setCustomerDraft({ name, nameKn: next, phone });
  const setPhone = (next: string) => shop.setCustomerDraft({ name, nameKn, phone: next });
  const [matches, setMatches] = useState<Customer[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Naming a customer is optional and most bills skip it, so the two fields stay folded away
  // until asked for. On a phone they were costing a quarter of the screen that the stock list
  // needed more.
  const [expanded, setExpanded] = useState(false);
  const seq = useRef(0);

  const query = name.trim() || phone.trim();

  /*
   * Build 110: whoever gets attached -- a scanned QR card, a suggestion, Add, a bill made from their
   * profile -- the bar shows their chip. It used to keep showing the empty boxes when the customer
   * came by a scan after Change or F2 had opened them (`open` stayed true), though the bill had
   * them. Compared by the object, so scanning the same customer again closes the boxes too.
   */
  const seenCustomer = useRef(shop.customer);
  useEffect(() => {
    if (shop.customer === seenCustomer.current) return;
    seenCustomer.current = shop.customer;
    if (!shop.customer) return;
    seq.current += 1; // a search still on its way is for the boxes that are closing
    setMatches([]);
    setSearching(false);
    setError(null);
    setPendingFocus(null);
    setOpen(false);
    setExpanded(false);
  }, [shop.customer]);

  /*
   * F2 / Shift+F2 / F3. With the boxes folded away (or an attached customer's chip
   * showing) there is nothing to focus yet, so the section opens and the wish waits for it.
   * An attached customer stays attached: the boxes open to look a different one up, exactly
   * as "Change" does, only without throwing the attached one away until one is picked.
   */
  if (focusRef) {
    focusRef.current = (field) => {
      const box = fieldRefs.current[field];
      if (customerFocusPlan(box != null) === 'focus') { box!.focus(); return; }
      setExpanded(true);
      if (shop.customer) setOpen(true);
      setPendingFocus(field);
    };
  }
  useEffect(() => {
    if (!pendingFocus) return;
    const box = fieldRefs.current[pendingFocus];
    if (!box) return;
    setPendingFocus(null);
    box.focus();
  });

  useEffect(() => {
    // An attached customer's open boxes (F2) look up a different one, so they search too.
    if ((shop.customer && !open) || query.length < 1) {
      setMatches([]);
      return;
    }
    // Debounced, and answers are dropped if a newer keystroke has already been sent -- otherwise
    // a slow reply overwrites the suggestions for what is now a different query.
    const mine = ++seq.current;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const found = await api.searchCustomers(query);
        if (seq.current === mine) setMatches(found);
      } catch {
        if (seq.current === mine) setMatches([]);
      } finally {
        if (seq.current === mine) setSearching(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query, shop.customer, open]);

  const attach = (customer: Customer) => {
    shop.setCustomer(customer);
    setMatches([]);
    setOpen(false);
    setExpanded(false);
    setError(null);
  };

  const saveNew = async () => {
    const fields = checkCustomer(name, phone, nameKn);
    if (!fields.ok) {
      setError(fields.error);
      return;
    }
    setError(null);
    try {
      await shop.saveCustomer({ name: fields.name, nameKn: fields.nameKn, phone: fields.phone });
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const detach = () => {
    shop.setCustomer(null);
    setName('');
    setPhone('');
    setOpen(true);
    setExpanded(true);
  };

  if (shop.customer && !open) {
    // Editing a saved bill: what they owed before it, as on a new bill (theirs now has the old bill in it).
    const c = shop.editing && shop.editing.customerId === shop.customer.id
      ? { ...shop.customer, balance: shop.editing.previousBalance }
      : shop.customer;
    return (
      <div className="customer-bar">
        <div className="customer-chip">
          {/* In the language picked in Settings, else the other one, else their number (build 110). */}
          <span className="grow ellipsis">
            <strong>{billingName(c, shop.lang) || c.phone || t('cust.unnamed')}</strong>
            {customerName(c, shop.lang) && c.phone ? <span className="muted small"> · {customerPhones(c).join(', ')}</span> : null}
          </span>
          {/* The balance if there is one, because that is the figure the shopkeeper is looking
              for; the bill count only when there is nothing more pressing to say. */}
          <span className="customer-figure">
            {c.balance !== 0
              ? t('cust.balanceOf', { amount: money(c.balance) })
              : c.billCount === 0
                ? t('cust.firstBill')
                : t('cust.totalOf', { amount: money(customerTotal(c)) })}
          </span>
          <button className="btn plain slim" onClick={detach}>{t('cust.change')}</button>
        </div>
      </div>
    );
  }

  // Nothing typed, nobody attached: offer the fields rather than presenting them.
  if (!shop.customer && !expanded) {
    return (
      <div className="customer-bar">
        <button type="button" className="customer-add" onClick={() => setExpanded(true)}>
          <CustomersIcon className="customer-add-icon" />
          <span className="grow">{t('cust.addOptional')}</span>
          <span className="customer-add-plus" aria-hidden="true">+</span>
        </button>
      </div>
    );
  }

  /*
   * Is the typed pair already one of the suggestions?
   *
   * Compared by phonetic key, not by text. Now that typing `ramesh` finds a customer stored as
   * ರಮೇಶ್, a literal comparison would call them different people -- so the shopkeeper would be
   * offered "Add this customer" for somebody already in the book, and one tap would make a
   * duplicate. The search finding them is exactly what makes this check need the same rule.
   */
  const exact = matches.some(
    (m) =>
      searchKey(m.name) === searchKey(name) && m.phone === phone.trim().replace(/\D/g, ''),
  );

  return (
    <div className="customer-bar">
      <div className="customer-box">
        {error ? <p className="error small" role="alert">{error}</p> : null}
        <div className="customer-fields">
        <input
          className="input"
          value={name}
          ref={(el) => { fieldRefs.current.name = el; }}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('cust.namePlaceholder')}
          aria-label={t('cust.nameAria')}
          autoComplete="off"
        />
        {/* A box of its own, for a Kannada keypad. The row wraps on a narrow screen, so this
            falls to its own line rather than crushing the other two. */}
        <input
          className="input"
          value={nameKn}
          ref={(el) => { fieldRefs.current.nameKn = el; }}
          onChange={(e) => setNameKn(e.target.value)}
          placeholder={t('cs.nameKn')}
          aria-label={t('cs.nameKn')}
          autoComplete="off"
        />
        <input
          className="input"
          value={phone}
          ref={(el) => { fieldRefs.current.phone = el; }}
          onChange={(e) => setPhone(e.target.value)}
          placeholder={t('cust.phonePlaceholder')}
          aria-label={t('cust.phoneAria')}
          inputMode="tel"
          autoComplete="off"
        />

          {query.length > 0 && !exact ? (
            <button className="btn plain slim" onClick={() => void saveNew()}>
              {searching ? t('cust.looking') : t('cust.addToBill')}
            </button>
          ) : null}

          {shop.customer ? (
            <button className="btn plain slim" onClick={() => setOpen(false)}>
              {t('cust.keep', { name: customerName(shop.customer, shop.lang) || shop.customer.phone })}
            </button>
          ) : null}
        </div>

        {/* Floated above the strip rather than sitting in it: a list that grows in flow would
            push a pinned footer up over the writing with every keystroke. */}
        {matches.length > 0 ? (
          <ul className="suggestions" aria-label={t('cust.matching')}>
            {matches.map((m) => (
              <li key={m.id}>
                <button className="suggestion" onClick={() => attach(m)}>
                  <span className="grow ellipsis">
                    <strong>{billingName(m, shop.lang) || t('cust.unnamed')}</strong>
                    {m.phone ? <span className="muted small"> · {customerPhones(m).join(', ')}</span> : null}
                  </span>
                  <span className="muted small">
                    {m.balance !== 0
                      ? t('cust.balanceOf', { amount: money(m.balance) })
                      : t('cust.totalOf', { amount: money(customerTotal(m)) })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
