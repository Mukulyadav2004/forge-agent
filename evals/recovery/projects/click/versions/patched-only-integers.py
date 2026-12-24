            message = e.message
            if hide_input and value in message:
                if "is not a valid integer" in message:
                    message = "'***' is not a valid integer."
                else:
                    message = _("The value you entered was invalid.")
            echo(_("Error: {message}").format(message=message), err=err)
