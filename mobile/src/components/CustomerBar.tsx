import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { checkCustomer, customerName, customerPhones, customerTotal, money, type Customer } from '@shridhar/shared';
import { billingName, customerFocusPlan, type CustomerField } from '@shridhar/shared';
import { Button, ErrorText } from './ui';
import { api } from '../lib/api';
import { useShop } from '../lib/useShop';
import { C } from '../theme';

/**
 * Customer name and number for the top of the slip.
 *
 * Typing either one searches the customers already on file and offers them, so a regular does not
 * get re-entered by hand -- which is how the same person ends up stored twice with the khata split
 * between the copies.
 */
/** The three boxes, so the bill screen's F2 / Shift+F2 / F3 can put the cursor in them. */
export type CustomerFields = { name: TextInput | null; nameKn: TextInput | null; phone: TextInput | null };
/** Set by the bar: puts the cursor in one of its boxes, opening the section first if needed. */
export type CustomerFocus = { current: ((field: CustomerField) => void) | null };

export function CustomerBar({ focusRef }: { focusRef?: CustomerFocus } = {}) {
  const fieldRefs = useRef<CustomerFields>({ name: null, nameKn: null, phone: null });
  /** A box asked for before it was mounted; focused by the effect below once it is. */
  const [pendingFocus, setPendingFocus] = useState<CustomerField | null>(null);
  // On a tablet the three boxes and the button share one row, as in the shop's sketch; a phone wraps.
  const wide = useWindowDimensions().width >= 600;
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
    // Debounced, and a stale answer is dropped: otherwise a slow reply overwrites the suggestions
    // for what is now a different query.
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const found = await api.searchCustomers(query);
        if (seq.current === mine) setMatches(found);
      } catch {
        if (seq.current === mine) setMatches([]);
      } finally {
        if (seq.current === mine) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query, shop.customer, open]);

  const attach = (customer: Customer) => {
    shop.setCustomer(customer);
    setMatches([]);
    setOpen(false);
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

  if (shop.customer && !open) {
    // Editing a saved bill: what they owed before it, as on a new bill -- theirs now already has
    // the old version of this bill in it, and did not move as Paid was changed.
    const c = shop.editing && shop.editing.customerId === shop.customer.id
      ? { ...shop.customer, balance: shop.editing.previousBalance }
      : shop.customer;
    // In the language picked in Settings, else the other one, else their number (build 110).
    const named = billingName(c, shop.lang);
    return (
      <View style={styles.chip}>
        {/* One line, because this strip is pinned above the totals now and every millimetre it
            takes is a millimetre off the writing area. Who they are on the left, what they owe
            on the right -- and the bill-count sentence only when there is no balance to say
            instead, since that is the number the shopkeeper is actually looking for. */}
        {/* The name is what the row is for (build 110): it takes the room, and a long one is cut
            short with an ellipsis rather than squeezed out by the button. */}
        <Text style={styles.chipName} numberOfLines={1} ellipsizeMode="tail">
          {named || c.phone || t('cust.unnamed')}
          {named && c.phone ? <Text style={styles.small}> · {customerPhones(c).join(', ')}</Text> : null}
        </Text>
        <Text style={styles.chipFigure} numberOfLines={1}>
          {c.balance !== 0
            ? t('cust.balanceOf', { amount: money(c.balance) })
            : c.billCount === 0
              ? t('cust.firstBill')
              : t('cust.totalOf', { amount: money(customerTotal(c)) })}
        </Text>
        <Button
          label={t('cust.change')}
          tone="plain"
          onPress={() => {
            shop.setCustomer(null);
            shop.setCustomerDraft({ name: '', nameKn: '', phone: '' });
            setOpen(true);
          }}
          style={styles.chipButton}
        />
      </View>
    );
  }

  return (
    <View style={styles.box}>
      {error ? <ErrorText>{error}</ErrorText> : null}

      {/* Above the strip, not inside it. A live-search list in flow would push a pinned footer
          up over the writing with every keystroke. */}
      {matches.length > 0 ? (
        <View style={styles.matches}>
          <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>
            {matches.map((m) => (
              <Pressable key={m.id} style={styles.suggestion} onPress={() => attach(m)}>
                <Text style={{ flex: 1, color: C.ink }} numberOfLines={1}>
                  {billingName(m, shop.lang) || t('cust.unnamed')}
                  {m.phone ? <Text style={styles.small}> · {customerPhones(m).join(', ')}</Text> : null}
                </Text>
                <Text style={styles.small}>
                  {m.balance !== 0
                    ? t('cust.balanceOf', { amount: money(m.balance) })
                    : t('cust.totalOf', { amount: money(customerTotal(m)) })}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.fields}>
        <TextInput
          style={[styles.input, { flex: 2 }]}
          value={name}
          ref={(el) => { fieldRefs.current.name = el; }}
          onChangeText={setName}
          placeholder={t('cust.namePlaceholder')}
          placeholderTextColor={C.soft}
        />
        {/* A box of its own, for a Kannada keypad. The row wraps on a narrow screen, so this
            falls to its own line rather than crushing the other two. */}
        <TextInput
          style={[styles.input, { flex: 2 }]}
          value={nameKn}
          ref={(el) => { fieldRefs.current.nameKn = el; }}
          onChangeText={setNameKn}
          placeholder={t('cs.nameKn')}
          placeholderTextColor={C.soft}
        />
        <TextInput
          style={[styles.input, { flex: 1 }]}
          value={phone}
          ref={(el) => { fieldRefs.current.phone = el; }}
          onChangeText={setPhone}
          placeholder={t('cust.phonePlaceholder')}
          placeholderTextColor={C.soft}
          keyboardType="phone-pad"
        />

        {query.length > 0 ? (
          <Button
            label={searching ? t('cust.looking') : t('cust.addToBill')}
            tone="plain"
            onPress={() => void saveNew()}
            style={wide ? styles.slimInline : styles.slim}
          />
        ) : null}
        {/* Opened by F2 with someone attached: back to them without picking anyone else. */}
        {shop.customer ? (
          <Button
            label={t('cust.keep', { name: customerName(shop.customer, shop.lang) || shop.customer.phone || t('cust.unnamed') })}
            tone="plain"
            onPress={() => setOpen(false)}
            style={wide ? styles.slimInline : styles.slim}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginBottom: 10 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.card,
    borderWidth: 1, borderColor: C.line, borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10,
  },
  chipName: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: '700', color: C.ink },
  chipFigure: { flexShrink: 0, fontSize: 13, fontWeight: '700', color: C.accentDeep },
  /* Change, at the right end: its own size, never a whole row's (slim's flexBasis 100% squeezed
     the name out of the chip, build 110). */
  chipButton: { flexShrink: 0 },
  small: { fontSize: 12, color: C.soft, fontWeight: '400' },
  /* The two fields share a row; the button wraps onto the next one. Inline, its label refuses
     to shrink and squeezes the inputs down to a thumb's width. */
  fields: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  /* Capped and scrolling, so a long list of Rameshes cannot grow the footer without limit. */
  matches: {
    maxHeight: 150, marginBottom: 8, backgroundColor: C.card,
    borderWidth: 1, borderColor: C.lineStrong, borderRadius: 10, overflow: 'hidden',
  },
  input: {
    backgroundColor: C.card, borderWidth: 1, borderColor: C.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: C.ink, minHeight: 46,
  },
  suggestion: {
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 11, paddingHorizontal: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  slim: { flexBasis: '100%', minHeight: 46, paddingVertical: 8, paddingHorizontal: 14 },
  slimInline: { minHeight: 46, paddingVertical: 8, paddingHorizontal: 12, flexShrink: 0 },
});
