            message = e.message
            if hide_input:
                # Mask the value where the type quotes it. Any other mention could be a coincidence, so say nothing about it.
                message = message.replace(repr(value), "'***'")
                if str(value) in message:
                    message = _("The value you entered was invalid.")
            echo(_("Error: {message}").format(message=message), err=err)
