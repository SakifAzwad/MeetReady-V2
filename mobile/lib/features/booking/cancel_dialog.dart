import 'package:material_ui/material_ui.dart';

/// What the dialog answers: null when the host kept the meeting, otherwise
/// the reason (null when none was typed). A record, so "kept it" and
/// "cancelled without a reason" can't be confused.
typedef CancelAnswer = ({String? reason});

/// "Cancel this meeting?" (Day 35). Says who gets an email before the host
/// commits, and takes an optional reason, which goes into the guest's email.
class CancelDialog extends StatefulWidget {
  const CancelDialog({super.key, required this.guestFirstName, required this.team});

  final String guestFirstName;

  /// A team meeting: the other hosts are emailed too.
  final bool team;

  /// The server's limit (cancelBodySchema: max 500). Both count UTF-16 code
  /// units (Dart's String.length, JavaScript's), so the counter agrees with it.
  static const maxReason = 500;

  @override
  State<CancelDialog> createState() => _CancelDialogState();
}

class _CancelDialogState extends State<CancelDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final guest = widget.guestFirstName;
    final colors = Theme.of(context).colorScheme;
    return AlertDialog(
      title: const Text('Cancel this meeting?'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.team
                ? '$guest and the other hosts will get an email.'
                : '$guest will get an email.',
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _reason,
            maxLength: CancelDialog.maxReason,
            minLines: 1,
            maxLines: 4,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              labelText: 'Reason (optional)',
              helperText: 'Shown to $guest in the email.',
            ),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Keep it')),
        FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: colors.error,
            foregroundColor: colors.onError,
          ),
          onPressed: () {
            final reason = _reason.text.trim();
            Navigator.of(context).pop<CancelAnswer>((reason: reason.isEmpty ? null : reason));
          },
          child: const Text('Cancel meeting'),
        ),
      ],
    );
  }
}
